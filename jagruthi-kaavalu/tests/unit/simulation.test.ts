import { describe, expect, it } from "vitest";
import { SCENARIOS, scenarioByKey } from "@/simulation/scenarios";
import { advance, initialSimState, LOCAL_COUNTDOWN_STEPS } from "@/lib/domain/simulation";
import { rngFor } from "@/lib/domain/rng";

function run(key: string, seed = 42) {
  const sc = scenarioByKey(key)!;
  let st = initialSimState();
  const all: ReturnType<typeof advance>[] = [];
  for (let i = 0; i < sc.steps; i++) { const r = advance(st, sc.frame(i, rngFor(seed, i)), i); st = r.state; all.push(r); }
  return { all, st, kinds: all.flatMap((r) => r.events.map((e) => e.kind)) };
}

describe("simulation scenarios", () => {
  it("has exactly 25 uniquely keyed scenarios", () => {
    expect(SCENARIOS).toHaveLength(25);
    expect(new Set(SCENARIOS.map((s) => s.key)).size).toBe(25);
  });
  it("is reproducible for a seed", () => {
    expect(JSON.stringify(run("both_increase", 7).all)).toBe(JSON.stringify(run("both_increase", 7).all));
  });
  it("normal ambient stays inside the observed envelope and never warns", () => {
    const { all, kinds } = run("normal_ambient");
    expect(kinds).not.toContain("warning_raised");
    for (const r of all) { expect(r.local!.mq6!).toBeGreaterThan(210); expect(r.local!.mq6!).toBeLessThan(270); }
  });
  it("a two-sample spike does not warn", () => expect(run("short_spike").kinds).not.toContain("warning_raised"));
  for (const k of ["gradual_mq6", "gradual_mq2", "both_increase", "persistent_abnormal"]) {
    it(`${k} raises the experimental warning`, () => expect(run(k).kinds).toContain("warning_raised"));
  }
  it("ignored warning isolates locally after the countdown", () => {
    const { kinds, st, all } = run("user_ignores");
    expect(kinds).toContain("local_isolation");
    expect(st.valve).toBe("closed");
    const raised = all.findIndex((r) => r.events.some((e) => e.kind === "warning_raised"));
    const iso = all.findIndex((r) => r.events.some((e) => e.kind === "local_isolation"));
    expect(iso - raised).toBe(LOCAL_COUNTDOWN_STEPS);
  });
  it("detects locally and buffers during a network outage", () => {
    const { all, kinds } = run("network_failure");
    expect(kinds).toContain("network_down");
    expect(kinds).toContain("warning_raised");
    const flush = all.find((r) => r.events.some((e) => e.kind === "link_restored"))!;
    expect(flush.upload.length).toBe(31);
  });
  it("power loss closes the NC valve and it stays closed on restore", () => {
    const { kinds, st } = run("power_failure");
    expect(kinds).toEqual(expect.arrayContaining(["power_loss", "device_offline", "device_online", "valve_stays_closed"]));
    expect(st.valve).toBe("closed");
  });
  it("disconnected, stuck and DHT faults are reported", () => {
    expect(run("sensor_disconnected").kinds).toContain("sensor_fault");
    expect(run("stuck_sensor").kinds).toContain("sensor_fault");
    expect(run("dht22_failure").kinds).toContain("dht_failure");
    expect(run("adc_saturation").kinds).toContain("adc_saturation");
  });
  it("IR detection never changes protection", () => {
    const { kinds } = run("ir_object");
    expect(kinds).toContain("ir_detected");
    expect(kinds).not.toContain("warning_raised");
  });
});

import { parseReplayCsv } from "@/lib/domain/replay";
describe("replay CSV parsing", () => {
  it("parses rows, skips headers and clamps ADC", () => {
    const rows = parseReplayCsv("mq6,mq2,temperature,humidity,ir\n239,775,27.1,44.6,0\n5000,-1,,,1\n");
    expect(rows).toEqual([
      { mq6: 239, mq2: 775, temperature: 27.1, humidity: 44.6, ir: false },
      { mq6: 4095, mq2: 0, temperature: null, humidity: null, ir: true },
    ]);
  });
});
