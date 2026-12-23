import { describe, expect, it } from "vitest";
import { householdInsights, type InsightInput } from "@/lib/domain/insights";

const base: InsightInput = {
  source: "physical", hasPhysical: true, hasVirtual: false,
  device: { kind: "physical", online: true, lastSeenAt: "2026-11-30T05:00:00Z", sensorsValid: { mq6: true, mq2: true } },
  readings: 1000, validGas: 1000, coverage: { monitoredPct: 99, interruptions: 0, longestGapMs: null },
  alerts: { active: 0, total: 0, possibleLeaks: 0, unacknowledged: 0 }, pushConfigured: true, membersWithoutPush: 0, invitationsExpiringSoon: 0,
};
const ids = (i: InsightInput) => householdInsights(i).map((x) => x.id);

describe("household insights", () => {
  it("a healthy, fully reporting household produces no insights (and no 'safe' claim either)", () => {
    expect(ids(base)).toEqual([]);
  });
  it("never-reported devices do not also produce offline / no-data noise", () => {
    expect(ids({ ...base, device: { ...base.device!, lastSeenAt: null, online: false }, readings: 0, validGas: 0 })).toEqual(["neverReported"]);
  });
  it("offline device, readings with no valid gas data, interruptions and low coverage", () => {
    const r = householdInsights({ ...base, device: { ...base.device!, online: false }, validGas: 0,
      coverage: { monitoredPct: 42.5, interruptions: 4, longestGapMs: 3_600_000 } });
    expect(r.map((x) => x.id)).toEqual(["deviceOffline", "noValidGas", "interruptions", "lowCoverage"]);
    expect(r.find((x) => x.id === "interruptions")!.params).toEqual({ n: 4, longestMin: 60 });
  });
  it("exactly at the thresholds: 2 interruptions and 90 % monitoring are not flagged", () => {
    expect(ids({ ...base, coverage: { monitoredPct: 90, interruptions: 2, longestGapMs: 1000 } })).toEqual([]);
  });
  it("practice-only households are told so; no physical-device rules run", () => {
    expect(ids({ ...base, source: "practice", hasPhysical: false, hasVirtual: true, device: { ...base.device!, kind: "virtual" } })).toEqual(["practiceOnly"]);
  });
  it("alerts, acknowledgements and notifications; attention before info", () => {
    const r = ids({ ...base, alerts: { active: 1, total: 3, possibleLeaks: 2, unacknowledged: 1 }, pushConfigured: false, invitationsExpiringSoon: 1 });
    expect(r).toEqual(["activeAlerts", "unacknowledged", "repeatedWarnings", "pushNotConfigured", "invitationExpiring"]);
  });
  it("members without push are only reported when push is configured", () => {
    expect(ids({ ...base, membersWithoutPush: 2 })).toEqual(["membersWithoutPush"]);
    expect(ids({ ...base, pushConfigured: false, membersWithoutPush: 2 })).toEqual(["pushNotConfigured"]);
  });
});
