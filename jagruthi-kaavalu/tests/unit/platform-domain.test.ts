import { describe, expect, it } from "vitest";
import { HOUR_MS, hourFloor } from "@/lib/domain/rollup";
import { fleetCoverage, platformInsights, type FleetHour, type PlatformSnapshot } from "@/lib/domain/platform";

const H0 = hourFloor(Date.parse("2026-11-20T00:00:00Z"));
/** A fully covered hour: readings every 10 s (G = 90 s). */
function fullHour(h: number, ok = true): FleetHour {
  return { hourStart: h, n: 360, firstT: h / 1000, lastT: h / 1000 + 3590, lastOk: ok, connS: 3590, monS: ok ? 3590 : 0, gaps: [], windowS: 90 };
}

describe("fleetCoverage", () => {
  const base = { from: H0, to: H0 + 6 * HOUR_MS, now: H0 + 10 * HOUR_MS, enqueuedFrom: -Infinity };

  it("is device-time weighted (not an average of device percentages)", () => {
    // device a: 6 h measured, all monitored; device b: paired 4 h later, 2 h measured, not monitored
    const r = fleetCoverage({ ...base,
      devices: [{ id: "a", householdRef: "H-1", demo: false, pairedAt: H0, windowS: 90 }, { id: "b", householdRef: "H-2", demo: false, pairedAt: H0 + 4 * HOUR_MS, windowS: 90 }],
      hours: new Map([["a", Array.from({ length: 6 }, (_, i) => fullHour(H0 + i * HOUR_MS))], ["b", [fullHour(H0 + 4 * HOUR_MS, false), fullHour(H0 + 5 * HOUR_MS, false)]]]),
      pending: new Map() });
    const a = r.devices.find((d) => d.id === "a")!, b = r.devices.find((d) => d.id === "b")!;
    expect([a.measuredMs, a.monitoredMs, a.interruptions]).toEqual([6 * HOUR_MS, 6 * HOUR_MS, 0]);
    expect([b.measuredMs, b.monitoredMs]).toEqual([2 * HOUR_MS, 0]);
    expect(r.fleet.monitoredPct).toBe(75);        // 6 h of 8 device-hours; the mean of 100 % and 0 % would be 50 %
    expect(r.distribution).toMatchObject({ "99": 1, lt80: 1 });
  });

  it("pending hours are excluded from measured time (never counted as downtime) and do not create false interruptions", () => {
    const hours = Array.from({ length: 6 }, (_, i) => fullHour(H0 + i * HOUR_MS));
    const r = fleetCoverage({ ...base, devices: [{ id: "a", householdRef: "H-1", demo: false, pairedAt: H0, windowS: 90 }],
      hours: new Map([["a", hours.filter((h) => h.hourStart !== H0 + 2 * HOUR_MS)]]), pending: new Map([["a", new Set([H0 + 2 * HOUR_MS])]]) });
    const a = r.devices[0]!;
    expect([a.measuredMs, a.pendingMs, a.monitoredMs, a.interruptions]).toEqual([5 * HOUR_MS, HOUR_MS, 5 * HOUR_MS, 0]);
    expect(r.fleet.pendingPct).toBeCloseTo(16.7, 1);
  });

  it("an hour without readings that is processed IS downtime; history before the backfill horizon is pending", () => {
    const r = fleetCoverage({ ...base, enqueuedFrom: H0 + 2 * HOUR_MS, devices: [{ id: "a", householdRef: "H-1", demo: false, pairedAt: H0, windowS: 90 }],
      hours: new Map([["a", [fullHour(H0 + 2 * HOUR_MS), fullHour(H0 + 3 * HOUR_MS), fullHour(H0 + 5 * HOUR_MS)]]]), pending: new Map() });
    const a = r.devices[0]!;
    expect(a.pendingMs).toBe(2 * HOUR_MS);
    expect(a.measuredMs).toBe(4 * HOUR_MS);
    // hour 4 had no readings: covered only by the 90 s tail of hour 3's last reading (which ends 10 s before hour 4)
    expect(a.monitoredMs).toBe(3 * HOUR_MS + 80_000);
    expect(a.interruptions).toBe(1);
  });

  it("demonstration devices are reported but kept out of the fleet figures", () => {
    const r = fleetCoverage({ ...base, devices: [{ id: "d", householdRef: "H-9", demo: true, pairedAt: H0, windowS: 90 }],
      hours: new Map([["d", [fullHour(H0)]]]), pending: new Map() });
    expect(r.fleet.devices).toBe(0);
    expect(r.fleet.monitoredPct).toBeNull();
    expect(r.fleet.demonstrationDevices).toBe(1);
    expect(r.daily).toEqual([]);
  });
});

describe("platformInsights", () => {
  const quiet: PlatformSnapshot = {
    overview: { physicalDisconnected: 0, physicalNeverReported: 0, physicalUnpaired: 0, physicalSensorFault: 0, physicalConnected: 3, physicalPaired: 3 },
    rollup: { readyDirty: 0, oldestReadyHours: null, lastSuccessAgeHours: 0.2, backfillComplete: true, neverRun: false, oldestDirtyAgeDays: null, rawRetentionDays: 30 },
    push: { configured: true, attempts7d: 40, failed7d: 1 }, firmwareUnknown: 0,
    fleet: { repeatedInterruptions: 0, pendingPct: 0, devices: 3 }, research: { eligibleReadings: 1000, validGasPct: 99 }, db: { superuser: false, bypassRls: false },
  };
  it("a healthy platform produces no observations (no filler, no score)", () => {
    expect(platformInsights(quiet)).toEqual([]);
  });
  it("each rule fires only on its evidence, ordered by severity, with a destination", () => {
    const s: PlatformSnapshot = { ...quiet,
      overview: { ...quiet.overview, physicalDisconnected: 2, physicalUnpaired: 1, physicalSensorFault: 1 },
      rollup: { ...quiet.rollup, readyDirty: 12, lastSuccessAgeHours: 5, backfillComplete: false, oldestDirtyAgeDays: 25 },
      push: { configured: true, attempts7d: 20, failed7d: 10 }, firmwareUnknown: 2, db: { superuser: true, bypassRls: true },
      research: { eligibleReadings: 100, validGasPct: 70 }, fleet: { repeatedInterruptions: 1, pendingPct: 40, devices: 3 } };
    const ids = platformInsights(s).map((i) => `${i.severity}:${i.id}`);
    expect(ids).toEqual([
      "warning:db_privileged", "warning:stale_devices", "warning:sensor_faults", "warning:repeated_interruptions", "warning:rollup_stale",
      "warning:retention_pressure", "warning:push_failures", "info:backfill_incomplete", "info:unpaired", "info:firmware_unknown",
      "info:coverage_evidence", "info:research_quality"]);
    expect(platformInsights(s).every((i) => i.href.startsWith("/system"))).toBe(true);
  });
  it("unconfigured push is reported as configuration state, not as failures", () => {
    const ids = platformInsights({ ...quiet, push: { configured: false, attempts7d: 0, failed7d: 0 } }).map((i) => i.id);
    expect(ids).toEqual(["push_unconfigured"]);
  });
});
