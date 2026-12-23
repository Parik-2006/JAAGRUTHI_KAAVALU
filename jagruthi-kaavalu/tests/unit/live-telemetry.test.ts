import { describe, expect, it } from "vitest";
import { baselineReady, chartPoints, classify, connectionState, deviceState, ledView, mergeReadings, type LiveReading } from "@/lib/domain/live-telemetry";

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
let nextId = 1;
function r(at: number, over: Partial<LiveReading> = {}): LiveReading {
  const iso = new Date(at).toISOString();
  return {
    id: nextId++, sampledAt: iso, receivedAt: iso, mq6: 300, mq2: 700, t: 28, h: 60, ir: false,
    mq6Baseline: 290, mq2Baseline: 690, mq6Threshold: 390, mq2Threshold: 897,
    red: false, green: true, blue: false, blueMode: "off", buzzer: false, highCount: 0, highRequired: 3, baselineReady: true,
    status: "BELOW_TEST_THRESHOLDS", mq6Valid: true, mq2Valid: true, dhtValid: true, firmware: "jk-usb-1.0.0", simulated: false, warmingUp: false,
    ...over,
  };
}
const series = (n: number, over: (i: number) => Partial<LiveReading> = () => ({})) => Array.from({ length: n }, (_, i) => r(T0 + i * 2500, over(i)));

describe("connection and readiness", () => {
  it("is connected only while the newest reading is recent on the server clock", () => {
    const at = new Date(T0).toISOString();
    expect(connectionState(at, T0 + 9_000, 2500)).toBe("connected");
    expect(connectionState(at, T0 + 11_000, 2500)).toBe("disconnected");
    expect(connectionState(null, T0, 2500)).toBe("never");
  });
  it("is not ready while the baseline is missing (thresholds 0, as before pressing B)", () => {
    expect(baselineReady(r(T0, { baselineReady: false, mq6Threshold: 0, mq2Threshold: 0, status: "WAITING_FOR_BASELINE" }))).toBe(false);
    // older firmware without baseline_ready: thresholds of 0 still mean "not ready"
    expect(baselineReady(r(T0, { baselineReady: null, warmingUp: false, mq6Threshold: 0, mq2Threshold: 0 }))).toBe(false);
    expect(baselineReady(r(T0))).toBe(true);
    expect(deviceState("connected", r(T0, { baselineReady: false }))).toBe("initializing");
  });
  it("shows reported LED states only while connected; blinking comes from the device", () => {
    expect(ledView(true, "connected")).toBe("on");
    expect(ledView(false, "connected", "blinking")).toBe("blinking");
    expect(ledView(true, "disconnected")).toBe("unknown");
    expect(ledView(null, "connected")).toBe("unknown");
  });
});

describe("classification", () => {
  it("1. LPG leakage indication: the firmware alarm is a gas alarm, and never cooking", () => {
    const recent = series(10, (i) => ({ ir: true, t: 28 + i * 0.5 }));
    const latest = r(T0 + 25_000, { mq6: 900, highCount: 3, red: true, buzzer: true, status: "GAS_SENSOR_WARNING", ir: true, t: 34 });
    const c = classify(latest, [...recent, latest], "connected");
    expect(c.gas).toBe("alarm");
    expect(c.cooking).toBe("suppressed_by_gas");
  });
  it("a reading over threshold before the alarm is 'elevated' and also suppresses cooking", () => {
    const latest = r(T0, { mq2: 950, highCount: 1 });
    expect(classify(latest, [latest], "connected")).toMatchObject({ gas: "elevated", cooking: "suppressed_by_gas" });
  });
  it("the firmware software simulation is reported as a simulated alarm", () => {
    const latest = r(T0, { red: true, buzzer: true, status: "SIMULATED_GAS_LEAKAGE", simulated: true });
    expect(classify(latest, [latest], "connected").gas).toBe("simulated_alarm");
  });
  it("2. flame / fire detection is always unavailable (no flame sensor; IR is a proximity sensor)", () => {
    const recent = series(10, (i) => ({ ir: true, t: 30 + i * 2 }));
    expect(classify(recent.at(-1)!, recent, "connected").fire).toBe("unavailable");
  });
  it("3. possible cooking activity needs presence AND a temperature rise, with gas below thresholds", () => {
    const cooking = series(12, (i) => ({ ir: true, t: 28 + i * 0.3 }));
    expect(classify(cooking.at(-1)!, cooking, "connected")).toMatchObject({ gas: "normal", cooking: "possible" });
    const presence = series(12, () => ({ ir: true }));
    expect(classify(presence.at(-1)!, presence, "connected").cooking).toBe("presence_only");
    const quiet = series(12);
    expect(classify(quiet.at(-1)!, quiet, "connected").cooking).toBe("none");
  });
  it("nothing is classified without a valid baseline or while disconnected", () => {
    const s = series(12, () => ({ ir: true, baselineReady: false, mq6Threshold: 0, mq2Threshold: 0, status: "WAITING_FOR_BASELINE" }));
    expect(classify(s.at(-1)!, s, "connected")).toMatchObject({ gas: "not_ready", cooking: "unavailable" });
    expect(classify(s.at(-1)!, s, "disconnected")).toMatchObject({ gas: "unavailable", cooking: "unavailable" });
  });
});

describe("charts and buffer", () => {
  it("draws only stored samples and breaks the line at gaps and after the device went silent", () => {
    const a = series(3);                                   // 0, 2.5, 5 s
    const b = [r(T0 + 60_000), r(T0 + 62_500)];            // 55 s gap
    const pts = chartPoints([...a, ...b], T0 + 120_000, 5 * 60_000, 2500);
    const nulls = pts.filter((p) => p.mq6 === null).length;
    expect(pts.length).toBe(5 + 2);                        // 5 samples, 1 gap break, 1 trailing break
    expect(nulls).toBe(2);
  });
  it("leaves invalid sensor values out instead of drawing them", () => {
    const pts = chartPoints([r(T0, { mq6: 0, mq6Valid: false, dhtValid: false })], T0 + 1000, 60_000, 2500);
    expect(pts[0]).toMatchObject({ mq6: null, mq2: 700, t: null, h: null });
  });
  it("merges by id, drops readings older than the window and stays bounded", () => {
    const old = r(T0 - 20 * 60_000);
    const a = series(5);
    const merged = mergeReadings([old, ...a.slice(0, 3)], [...a.slice(2)], T0 + 20_000, 15 * 60_000);
    expect(merged.map((x) => x.id)).toEqual(a.map((x) => x.id));
    expect(mergeReadings([], series(50), T0 + 200_000, 15 * 60_000, 10)).toHaveLength(10);
  });
});
