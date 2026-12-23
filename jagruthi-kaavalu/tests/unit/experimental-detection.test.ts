import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXP_CONFIG, ExperimentalDetector, isExperimentalOnly, parseDatasetCsv, replay, type ExpSample,
} from "@/lib/domain/experimental-detection";
import { parseLine, telemetryBody, warningSources } from "../../scripts/bridge/protocol";
import { telemetrySchema } from "@/lib/schemas/device";
import { classify, type LiveReading } from "@/lib/domain/live-telemetry";

const WARM = 200_000;
const s = (mq6: number, mq2: number, i = 0, over: Partial<ExpSample> = {}): ExpSample =>
  ({ mq6, mq2, uptimeMs: WARM + i * 2500, baselineReady: false, tempC: 27, ...over });

describe("experimental anomaly detector", () => {
  it("defaults match the firmware header exactly", () => {
    const h = readFileSync("firmware/jk_live_usb/experimental_detector.h", "utf8");
    const v = (name: string) => Number(h.match(new RegExp(`\\b${name} = (\\d+)`))![1]);
    expect({ mq6Trigger: v("mq6Trigger"), mq2Trigger: v("mq2Trigger"), mq6Clear: v("mq6Clear"), mq2Clear: v("mq2Clear"),
      triggerCount: v("triggerCount"), clearCount: v("clearCount"), warmupMs: v("warmupMs"), adcLowRail: v("adcLowRail") })
      .toEqual({ mq6Trigger: 700, mq2Trigger: 1800, mq6Clear: 650, mq2Clear: 1650, triggerCount: 3, clearCount: 4, warmupMs: 120000, adcLowRail: 5 });
    expect(DEFAULT_EXP_CONFIG).toMatchObject({ mq6Trigger: 700, mq2Trigger: 1800, mq6Clear: 650, mq2Clear: 1650, triggerCount: 3, clearCount: 4,
      warmupMs: 120_000, adcLowRail: 5, tempSupportC: 30, requireBaseline: false });
  });

  it("needs 3 consecutive valid elevated samples (either sensor)", () => {
    const d = new ExperimentalDetector();
    d.step(s(710, 900, 0)); d.step(s(400, 1900, 1));
    expect(d.s.alarm).toBe(false);
    expect(d.step(s(705, 1000, 2))).toMatchObject({ alarm: true, triggeredNow: true, elevatedCount: 3 });
    d.reset();
    d.step(s(710, 900, 0)); d.step(s(500, 900, 1)); d.step(s(710, 900, 2)); d.step(s(710, 900, 3));
    expect(d.s.alarm).toBe(false);
  });

  it("ignores the sensor warm-up and a disconnected sensor", () => {
    const d = new ExperimentalDetector();
    for (let i = 0; i < 20; i++) d.step(s(400, 3100, i, { uptimeMs: 5000 + i * 2500 }));
    expect(d.s).toMatchObject({ alarm: false, ready: false });
    d.step(s(800, 900, 0)); d.step(s(800, 900, 1)); d.step(s(800, 0, 2)); d.step(s(800, 900, 3));
    expect(d.s.alarm).toBe(false);
  });

  it("clears only after 4 valid samples below the recovery levels (hysteresis)", () => {
    const d = new ExperimentalDetector();
    for (let i = 0; i < 3; i++) d.step(s(800, 900, i));
    for (let i = 0; i < 10; i++) d.step(s(680, 1700, 3 + i));   // between clear and trigger: stays latched
    expect(d.s.alarm).toBe(true);
    for (let i = 0; i < 3; i++) d.step(s(500, 1000, 20 + i));
    d.step(s(500, 0, 23));                                    // an invalid sample restarts the recovery count
    for (let i = 0; i < 3; i++) d.step(s(500, 1000, 24 + i));
    expect(d.s.alarm).toBe(true);
    expect(d.step(s(500, 1000, 27))).toMatchObject({ alarm: false, clearedNow: true });
  });

  it("uses temperature as supporting evidence only", () => {
    const d = new ExperimentalDetector();
    for (let i = 0; i < 6; i++) d.step(s(400, 900, i, { tempC: 48 }));
    expect(d.s).toMatchObject({ alarm: false, tempSupport: true });
  });

  it("labels only experimental-only alerts as experimental", () => {
    expect(isExperimentalOnly({ detection: ["experimental"] })).toBe(true);
    expect(isExperimentalOnly({ detection: ["experimental", "relative"] })).toBe(false);
    expect(isExperimentalOnly({ software_simulation: true })).toBe(false);
  });
});

const DATASET = path.resolve(process.cwd(), "..", "DATASET");
describe.skipIf(!existsSync(DATASET))("recorded dataset replay (read-only)", () => {
  const load = (f: string) => parseDatasetCsv(readFileSync(path.join(DATASET, f), "utf8"));
  const files = existsSync(DATASET) ? readdirSync(DATASET).filter((f) => f.endsWith(".csv")) : [];
  it("no false alarm in normal air (including the power-on transient) or IR-hand recordings", () => {
    for (const f of files.filter((x) => /normal|ir_hand/i.test(x))) expect(replay(load(f)).incidents, f).toHaveLength(0);
  });
  it("detects every lighter recording, one alert per ongoing incident", () => {
    const lighter = files.filter((x) => /lighter/i.test(x));
    expect(lighter.length).toBeGreaterThan(0);
    for (const f of lighter) {
      const r = replay(load(f));
      expect(r.incidents.length, f).toBeGreaterThan(0);
      // fewer incidents than elevated bursts: the hysteresis merges a continuing exposure
      expect(r.incidents.length).toBeLessThanOrEqual(3);
    }
  });
});

// ---------------------------------------------------------------- bridge and dashboard

const EXP0 = ',"xm":true,"xi":true,"xa":true,"xn":3,"xr":3,"x6":700,"x2":1800,"xh6":650,"xh2":1650,"xt":30.0,"xts":false,"xw":120';
const EXP = EXP0 + ',"xs":false';
const line = (over: string, exp = EXP) => '@JK {"v":1,"fw":"jk-usb-1.1.0","boot":"1a2b3c4d","seq":9,"up":300000,"int":2500,"mq6":760,"mq2":1500,' +
  '"b6":0,"b2":0,"t6":0,"t2":0,"t":27.4,"h":44.0,"dht":true,"ir":false,"g":true,"r":true,"bl":"off","bz":true,"hc":0,"hr":3,' +
  `"cal":"waiting","sim":false,"warn":false,"st":"EXPERIMENTAL_ANOMALY"${exp}${over}}`;

describe("bridge: experimental fields", () => {
  it("parses them all-or-none and keeps older firmware lines valid", () => {
    expect(parseLine(line(""))).toMatchObject({ xa: true, x6: 700, xh2: 1650 });
    expect(parseLine(line("", ',"xm":true'))).toBeNull();
    expect(parseLine(line("", ""))?.xm).toBeUndefined();
  });

  it("reports an experimental anomaly as a real local warning, never as a device test", () => {
    const a = parseLine(line(""))!;
    const body = telemetryBody([{ ...a, at: Date.now() }]);
    expect(body).toMatchObject({ local_warning: true, software_simulation: false, warning_sources: ["experimental"],
      experimental: { enabled: true, mq6: 700, mq2: 1800, mq6_clear: 650, mq2_clear: 1650, required: 3 } });
    expect(body.readings[0]).toMatchObject({ exp: { enabled: true, ready: true, alarm: true, count: 3 }, leds: { r: true, g: true } });
    expect(telemetrySchema.safeParse(body).success).toBe(true);
    // the "1" simulation together with a real anomaly: the real one wins
    const both = parseLine(line("").replace('"sim":false', '"sim":true'))!;
    expect(telemetryBody([{ ...both, at: Date.now() }])).toMatchObject({ software_simulation: false, warning_sources: ["experimental", "simulation"] });
    // X self-test: synthetic readings drive the alarm, reported as a test
    const selfTest = parseLine(line("", EXP0 + ',"xs":true').replace("EXPERIMENTAL_ANOMALY", "EXPERIMENTAL_SELF_TEST"))!;
    expect(telemetryBody([{ ...selfTest, at: Date.now() }])).toMatchObject({ local_warning: true, software_simulation: true, warning_sources: ["experimental_self_test"] });
    expect(isExperimentalOnly({ detection: ["experimental_self_test"] })).toBe(true);
    const simOnly = parseLine(line("", EXP.replace('"xa":true', '"xa":false')).replace('"sim":false', '"sim":true'))!;
    expect(warningSources(simOnly)).toEqual(["simulation"]);
    expect(telemetryBody([{ ...simOnly, at: Date.now() }]).software_simulation).toBe(true);
  });
});

describe("dashboard classification with experimental detection", () => {
  const base = (over: Partial<LiveReading>): LiveReading => ({
    id: 1, sampledAt: new Date().toISOString(), receivedAt: new Date().toISOString(), mq6: 760, mq2: 1500, t: 27, h: 44, ir: true,
    mq6Baseline: 0, mq2Baseline: 0, mq6Threshold: 0, mq2Threshold: 0, red: true, green: true, blue: true, blueMode: "blinking", buzzer: true,
    highCount: 0, highRequired: 3, baselineReady: false, status: "EXPERIMENTAL_ANOMALY", mq6Valid: true, mq2Valid: true, dhtValid: true,
    firmware: "jk-usb-1.1.0", simulated: false, warmingUp: true, expEnabled: true, expReady: true, expAlarm: true, expCount: 3, expRequired: 3, ...over,
  });
  it("is an experimental alarm, outranked by the calibrated alarm, and never cooking", () => {
    expect(classify(base({}), [], "connected")).toMatchObject({ gas: "experimental_alarm", cooking: "suppressed_by_gas" });
    expect(classify(base({ status: "GAS_SENSOR_WARNING" }), [], "connected").gas).toBe("alarm");
    expect(classify(base({ expAlarm: false, status: "WAITING_FOR_BASELINE", red: false, buzzer: false, expCount: 1 }), [], "connected").gas).toBe("elevated");
    expect(classify(base({ expAlarm: false, status: "SIMULATED_GAS_LEAKAGE", simulated: true }), [], "connected").gas).toBe("simulated_alarm");
    expect(classify(base({ status: "EXPERIMENTAL_SELF_TEST", simulated: true }), [], "connected").gas).toBe("simulated_alarm");
  });
});
