import { describe, expect, it } from "vitest";
import { deriveValveView, type ValveInput } from "@/lib/domain/valve";

const base = { kind: "virtual" as const, lastSeenAt: null, online: false, valveReported: "open", valveMode: "simulated", valveValidated: false };
const at = new Date().toISOString();

describe("deriveValveView", () => {
  it("no device", () => expect(deriveValveView(null)).toEqual({ kind: "no_device" }));

  it("never presents a database default as a report (virtual device never ran)", () => {
    expect(deriveValveView(base)).toEqual({ kind: "no_report" });
  });

  it("physical device without validated valve hardware is 'not installed', whatever the column says", () => {
    const d: ValveInput = { ...base, kind: "physical", valveMode: "physical", valveReported: "open", lastSeenAt: at, online: true };
    expect(deriveValveView(d)).toEqual({ kind: "not_installed" });
  });

  it("physical device that has never reported is no_report", () => {
    const d: ValveInput = { ...base, kind: "physical", valveMode: "physical", valveValidated: true, valveReported: null };
    expect(deriveValveView(d)).toEqual({ kind: "no_report" });
  });

  it("online physical report is last-reported, never 'confirmed'", () => {
    const d: ValveInput = { ...base, kind: "physical", valveMode: "physical", valveValidated: true, valveReported: "closed", lastSeenAt: at, online: true };
    expect(deriveValveView(d)).toEqual({ kind: "reported", value: "closed", simulated: false });
  });

  it("a report from a device that went quiet is stale", () => {
    const d: ValveInput = { ...base, kind: "physical", valveMode: "physical", valveValidated: true, valveReported: "open", lastSeenAt: at, online: false };
    expect(deriveValveView(d)).toEqual({ kind: "stale", value: "open", simulated: false });
  });

  it("simulated valves are flagged as simulated", () => {
    expect(deriveValveView({ ...base, lastSeenAt: at, online: true })).toEqual({ kind: "reported", value: "open", simulated: true });
    expect(deriveValveView({ ...base, lastSeenAt: at, online: false, valveReported: "closed" })).toEqual({ kind: "stale", value: "closed", simulated: true });
  });

  it("unrecognised values become unknown", () => {
    expect(deriveValveView({ ...base, lastSeenAt: at, online: true, valveReported: null })).toEqual({ kind: "reported", value: "unknown", simulated: true });
  });
});
