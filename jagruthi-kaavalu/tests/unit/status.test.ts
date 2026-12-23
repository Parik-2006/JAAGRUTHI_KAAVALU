import { describe, expect, it } from "vitest";
import { deriveHomeState, type StatusInput } from "@/lib/domain/status";

const now = Date.parse("2026-11-29T10:00:00Z");
const base: StatusInput = {
  now, activeAlertTypes: [], latestCommand: null, valveReported: "open",
  device: { kind: "physical", lastSeenAt: new Date(now - 10_000).toISOString(), uploadIntervalMs: 10_000, warmingUp: false, mq6Valid: true, mq2Valid: true, simulationRunning: false,
    lastValidGasAt: new Date(now - 10_000).toISOString() },
};

describe("home status", () => {
  it("normal fresh data -> no warning", () => expect(deriveHomeState(base)).toBe("no_warning"));
  it("stale data is never reported as fine", () =>
    expect(deriveHomeState({ ...base, device: { ...base.device!, lastSeenAt: new Date(now - 120_000).toISOString() } })).toBe("offline"));
  it("missing last-seen is offline", () => expect(deriveHomeState({ ...base, device: { ...base.device!, lastSeenAt: null } })).toBe("offline"));
  it("unknown sensor validity is unavailable", () =>
    expect(deriveHomeState({ ...base, device: { ...base.device!, mq6Valid: null } })).toBe("unavailable"));
  it("invalid sensor is a fault", () => expect(deriveHomeState({ ...base, device: { ...base.device!, mq2Valid: false } })).toBe("sensor_fault"));
  it("leak wins over offline", () =>
    expect(deriveHomeState({ ...base, activeAlertTypes: ["POSSIBLE_LEAK"], device: { ...base.device!, lastSeenAt: null } })).toBe("possible_leak"));
  it("open command -> requested", () =>
    expect(deriveHomeState({ ...base, activeAlertTypes: ["POSSIBLE_LEAK"], latestCommand: { status: "DELIVERED", isSimulation: false } })).toBe("shutoff_requested"));
  it("physical executed -> isolation unverified", () =>
    expect(deriveHomeState({ ...base, valveReported: "closed", latestCommand: { status: "ACKNOWLEDGED", isSimulation: false } })).toBe("isolation_unverified"));
  it("virtual executed -> simulated executed", () =>
    expect(deriveHomeState({ ...base, device: { ...base.device!, kind: "virtual", simulationRunning: true }, valveReported: "closed", latestCommand: { status: "EXECUTED", isSimulation: true } })).toBe("shutoff_executed"));
  it("local isolation without a command still shows shut-off", () =>
    expect(deriveHomeState({ ...base, activeAlertTypes: ["POSSIBLE_LEAK"], valveReported: "closed" })).toBe("isolation_unverified"));
  it("restored valve clears executed state", () =>
    expect(deriveHomeState({ ...base, valveReported: "open", latestCommand: { status: "ACKNOWLEDGED", isSimulation: false } })).toBe("no_warning"));
  it("idle virtual device is unavailable", () =>
    expect(deriveHomeState({ ...base, device: { ...base.device!, kind: "virtual" } })).toBe("unavailable"));
  it("no device", () => expect(deriveHomeState({ ...base, device: null })).toBe("no_device"));
  it("Phase 5.1: a connected device without a recent valid gas reading is never 'no warning'", () => {
    // still in contact (commands polled 10 s ago), last valid gas reading 10 minutes ago
    expect(deriveHomeState({ ...base, device: { ...base.device!, lastValidGasAt: new Date(now - 600_000).toISOString() } })).toBe("unavailable");
    // never a valid gas reading at all
    expect(deriveHomeState({ ...base, device: { ...base.device!, lastValidGasAt: null } })).toBe("unavailable");
    // a leak still wins, and a running practice on a virtual device is unaffected
    expect(deriveHomeState({ ...base, activeAlertTypes: ["POSSIBLE_LEAK"], device: { ...base.device!, lastValidGasAt: null } })).toBe("possible_leak");
    expect(deriveHomeState({ ...base, device: { ...base.device!, kind: "virtual", simulationRunning: true, lastValidGasAt: null } })).toBe("no_warning");
  });
});
