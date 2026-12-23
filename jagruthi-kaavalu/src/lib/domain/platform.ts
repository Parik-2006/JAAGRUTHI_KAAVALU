/** Platform (system administrator) analytics: pure functions, no I/O.
 *  Definitions: docs/architecture/SYSTEM_ADMIN_ARCHITECTURE.md. */
import { HOUR_MS, hourCeil, hourFloor, stitchCoverage, type HourPiece } from "./rollup";

export type FleetDevice = { id: string; householdRef: string; demo: boolean; pairedAt: number | null; windowS: number };
export type FleetHour = HourPiece & { windowS: number };

/**
 * Fleet monitoring coverage over whole IST hours in [from, to), from hourly summaries only.
 * Per device: measured from the first whole hour after max(from, pairing) to the last complete
 * hour. Hours that are awaiting (re)aggregation or not yet backfilled are "pending evidence": they
 * are removed from BOTH the measured time and the covered time (never counted as downtime). The
 * stretches between pending hours are stitched exactly like household coverage; a leading gap
 * shorter than G right after a pending hour is ignored because readings in the pending hour may
 * have covered it. Fleet figures are device-time-weighted: sum(monitored) / sum(measured), not an
 * average of per-device percentages.
 */
export function fleetCoverage(o: {
  devices: FleetDevice[]; hours: Map<string, FleetHour[]>; pending: Map<string, Set<number>>;
  from: number; to: number; now: number; enqueuedFrom: number;
}) {
  const end = Math.min(hourFloor(o.to), hourFloor(o.now));
  const perDevice: { id: string; householdRef: string; demo: boolean; measuredMs: number; connectedMs: number; monitoredMs: number; pendingMs: number;
    interruptions: number; readings: number; pct: number | null }[] = [];
  const daily = new Map<string, { measuredMs: number; connectedMs: number; monitoredMs: number; pendingMs: number }>();
  const dayAdd = (day: string, k: "measuredMs" | "connectedMs" | "monitoredMs" | "pendingMs", v: number) => {
    const x = daily.get(day) ?? { measuredMs: 0, connectedMs: 0, monitoredMs: 0, pendingMs: 0 };
    x[k] += v; daily.set(day, x);
  };
  const istDay = (ms: number) => new Date(ms + 19_800_000).toISOString().slice(0, 10);
  for (const d of o.devices) {
    if (d.windowS >= 3600) continue;                         // evidence longer than an hour: not summarised per hour
    const start = hourCeil(Math.max(o.from, d.pairedAt ?? o.from));
    if (start >= end) continue;
    const pend = o.pending.get(d.id) ?? new Set<number>();
    const all = o.hours.get(d.id) ?? [];
    const rows = new Map(all.filter((h) => h.windowS === d.windowS).map((h) => [h.hourStart, h]));
    // a summary computed with a different evidence window must be recomputed first
    const stale = new Set(all.filter((h) => h.windowS !== d.windowS).map((h) => h.hourStart));
    const isPending = (h: number) => h < o.enqueuedFrom || pend.has(h) || stale.has(h);
    let measured = 0, conn = 0, mon = 0, pendingMs = 0, interruptions = 0, readings = 0;
    // walk whole hours, splitting into segments of non-pending hours
    let segStart: number | null = null;
    const flush = (a: number, b: number) => {
      const prevHour = a - HOUR_MS;
      const prevKnown = !isPending(prevHour) && prevHour >= hourFloor(d.pairedAt ?? -Infinity);
      const pieces: HourPiece[] = [];
      if (prevKnown && rows.has(prevHour)) pieces.push(rows.get(prevHour)!);
      for (let h = a; h < b; h += HOUR_MS) if (rows.has(h)) pieces.push(rows.get(h)!);
      const c = stitchCoverage(pieces, a, b, d.windowS);
      let gaps = c.interruptions;
      // a short leading gap after unknown evidence is not a confirmed interruption
      if (!prevKnown) {
        const firstIn = pieces.find((p) => p.hourStart >= a);
        const lead = firstIn ? firstIn.firstT - a / 1000 : (b - a) / 1000;
        if (lead >= 1 && lead < d.windowS) gaps -= 1;
      }
      measured += b - a; conn += c.connectedMs; mon += c.monitoredMs; interruptions += gaps;
      readings += pieces.filter((p) => p.hourStart >= a).reduce((s, p) => s + p.n, 0);
      // daily fleet figures, like the headline figures, exclude demonstration devices
      if (!d.demo) for (const day of c.daily) {
        const key = istDay(Date.parse(day.day));
        dayAdd(key, "measuredMs", day.totalMs); dayAdd(key, "connectedMs", day.connectedMs); dayAdd(key, "monitoredMs", day.monitoredMs);
      }
    };
    for (let h = start; h < end; h += HOUR_MS) {
      if (isPending(h)) {
        if (segStart !== null) { flush(segStart, h); segStart = null; }
        pendingMs += HOUR_MS; if (!d.demo) dayAdd(istDay(h), "pendingMs", HOUR_MS);
      } else if (segStart === null) segStart = h;
    }
    if (segStart !== null) flush(segStart, end);
    perDevice.push({ id: d.id, householdRef: d.householdRef, demo: d.demo, measuredMs: measured, connectedMs: conn, monitoredMs: mon, pendingMs,
      interruptions, readings, pct: measured > 0 ? Math.round((mon / measured) * 1000) / 10 : null });
  }
  const real = perDevice.filter((d) => !d.demo);
  const sum = (xs: typeof perDevice, k: "measuredMs" | "connectedMs" | "monitoredMs" | "pendingMs") => xs.reduce((a, d) => a + d[k], 0);
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
  const band = (p: number | null) => (p === null ? "none" : p >= 99 ? "99" : p >= 95 ? "95" : p >= 80 ? "80" : "lt80");
  const distribution = { "99": 0, "95": 0, "80": 0, lt80: 0, none: 0 } as Record<string, number>;
  for (const d of real) distribution[band(d.pct)]!++;
  return {
    devices: perDevice,
    fleet: {
      devices: real.length, measuredMs: sum(real, "measuredMs"), connectedMs: sum(real, "connectedMs"), monitoredMs: sum(real, "monitoredMs"),
      pendingMs: sum(real, "pendingMs"), connectedPct: pct(sum(real, "connectedMs"), sum(real, "measuredMs")),
      monitoredPct: pct(sum(real, "monitoredMs"), sum(real, "measuredMs")),
      pendingPct: pct(sum(real, "pendingMs"), sum(real, "measuredMs") + sum(real, "pendingMs")),
      repeatedInterruptions: real.filter((d) => d.interruptions >= 3).length,
      demonstrationDevices: perDevice.length - real.length,
    },
    distribution,
    daily: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v, monitoredPct: pct(v.monitoredMs, v.measuredMs), connectedPct: pct(v.connectedMs, v.measuredMs) })),
  };
}

// ---------------------------------------------------------------- insights
export type InsightSeverity = "critical" | "warning" | "info";
export type PlatformInsight = { id: string; severity: InsightSeverity; metric: number | string; window: "now" | "period" | "7d"; href: string; params?: Record<string, string | number> };

export type PlatformSnapshot = {
  overview: { physicalDisconnected: number; physicalNeverReported: number; physicalUnpaired: number; physicalSensorFault: number; physicalConnected: number; physicalPaired: number };
  rollup: { readyDirty: number; oldestReadyHours: number | null; lastSuccessAgeHours: number | null; backfillComplete: boolean; neverRun: boolean; oldestDirtyAgeDays: number | null; rawRetentionDays: number };
  push: { configured: boolean; attempts7d: number; failed7d: number };
  firmwareUnknown: number;
  fleet: { repeatedInterruptions: number; pendingPct: number | null; devices: number } | null;
  research: { eligibleReadings: number; validGasPct: number | null } | null;
  db: { superuser: boolean; bypassRls: boolean };
};

/** Deterministic operational observations. Each rule needs explicit evidence; no forecasts, no
 *  health score, no household risk ranking, and nothing here can act on hardware. Ordered by
 *  severity, then by rule order. */
export function platformInsights(s: PlatformSnapshot): PlatformInsight[] {
  const out: PlatformInsight[] = [];
  const add = (i: PlatformInsight) => out.push(i);
  if (s.db.superuser || s.db.bypassRls) add({ id: "db_privileged", severity: "warning", metric: s.db.superuser ? "superuser" : "bypassrls", window: "now", href: "/system/health" });
  if (s.overview.physicalDisconnected >= 2) add({ id: "stale_devices", severity: "warning", metric: s.overview.physicalDisconnected, window: "now", href: "/system/devices?filter=disconnected" });
  else if (s.overview.physicalDisconnected === 1) add({ id: "stale_device", severity: "info", metric: 1, window: "now", href: "/system/devices?filter=disconnected" });
  if (s.overview.physicalSensorFault > 0) add({ id: "sensor_faults", severity: "warning", metric: s.overview.physicalSensorFault, window: "now", href: "/system/devices?filter=issues" });
  if (s.fleet && s.fleet.repeatedInterruptions > 0) add({ id: "repeated_interruptions", severity: "warning", metric: s.fleet.repeatedInterruptions, window: "period", href: "/system/analytics#connectivity" });
  if (s.rollup.readyDirty > 0 && (s.rollup.neverRun || (s.rollup.lastSuccessAgeHours ?? Infinity) > 2))
    add({ id: "rollup_stale", severity: "warning", metric: s.rollup.lastSuccessAgeHours === null ? "never" : Math.floor(s.rollup.lastSuccessAgeHours), window: "now", href: "/system/health#rollups" });
  else if (s.rollup.readyDirty > 0 && (s.rollup.oldestReadyHours ?? 0) > 3)
    add({ id: "rollup_backlog", severity: "info", metric: s.rollup.readyDirty, window: "now", href: "/system/health#rollups" });
  // aggregation work within 7 days of the raw-retention cutoff: raw evidence may be purged first
  if (s.rollup.oldestDirtyAgeDays !== null && s.rollup.oldestDirtyAgeDays > s.rollup.rawRetentionDays - 7)
    add({ id: "retention_pressure", severity: "warning", metric: Math.floor(s.rollup.oldestDirtyAgeDays), window: "now", href: "/system/health#retention" });
  if (!s.rollup.backfillComplete) add({ id: "backfill_incomplete", severity: "info", metric: "pending", window: "now", href: "/system/health#rollups" });
  if (s.push.configured && s.push.attempts7d >= 10 && s.push.failed7d / s.push.attempts7d > 0.2)
    add({ id: "push_failures", severity: "warning", metric: Math.round((s.push.failed7d / s.push.attempts7d) * 100), window: "7d", href: "/system/analytics#notifications" });
  if (!s.push.configured) add({ id: "push_unconfigured", severity: "info", metric: "off", window: "now", href: "/system/analytics#notifications" });
  if (s.overview.physicalNeverReported > 0) add({ id: "never_reported", severity: "info", metric: s.overview.physicalNeverReported, window: "now", href: "/system/devices?filter=never_reported" });
  if (s.overview.physicalUnpaired > 0) add({ id: "unpaired", severity: "info", metric: s.overview.physicalUnpaired, window: "now", href: "/system/devices?filter=unpaired" });
  if (s.firmwareUnknown > 0) add({ id: "firmware_unknown", severity: "info", metric: s.firmwareUnknown, window: "now", href: "/system/analytics#firmware" });
  if (s.fleet && s.fleet.devices > 0 && (s.fleet.pendingPct ?? 0) >= 25) add({ id: "coverage_evidence", severity: "info", metric: s.fleet.pendingPct!, window: "period", href: "/system/health#rollups" });
  if (s.research && s.research.eligibleReadings > 0 && s.research.validGasPct !== null && s.research.validGasPct < 90)
    add({ id: "research_quality", severity: "info", metric: s.research.validGasPct, window: "period", href: "/system/research" });
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.map((x, i) => ({ x, i })).sort((a, b) => rank[a.x.severity] - rank[b.x.severity] || a.i - b.i).map(({ x }) => x);
}
