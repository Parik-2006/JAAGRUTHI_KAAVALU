import "server-only";
import { asUser } from "../db";
import { databaseTenancy, householdTx } from "../tenancy/household";
import { householdContextSplit, memberNames, mergedActivity } from "../tenancy/views";
import type { CurrentUser, Membership } from "../auth";
import { isStale } from "@/lib/domain/status";
import { alertProvenance, evidenceWindowMs, mean, median, percent, uploadIntervalMs, type AnalyticsRange } from "@/lib/domain/analytics";
import { pushReady } from "../services/notifications";
import * as repo from "./repository";
import { hybridCoverage, hybridSensorSeries, rollupsEnabled, type AggregationInfo } from "./rollups";

type Admin = CurrentUser & { membership: Membership };
export type DataSource = "physical" | "practice";

const maskSerial = (s: string) => (s.length > 6 ? `${s.slice(0, 4)}…${s.slice(-3)}` : s);

/** Normalises notification-log details to stable reason keys (raw provider messages are never shown). */
export function skipReason(detail: string): "not_configured" | "no_subscription" | "disabled" | "practice" | "other" {
  const d = detail.toLowerCase();
  if (d.includes("not configured")) return "not_configured";
  if (d.includes("no subscription")) return "no_subscription";
  if (d.includes("disabled")) return "disabled";
  if (d.includes("simulat")) return "practice";
  return "other";
}

/** Alert and acknowledgement statistics from incident rows. Only "real" incidents (not practice,
 *  not device test mode) count towards household figures; the other two are reported separately.
 *  Acknowledgement time = first acknowledgement by anyone in the household - alert start. */
export function alertStats(rows: repo.AlertRow[], provenance: "real" | "practice") {
  const tagged = rows.map((a) => ({ ...a, prov: alertProvenance({ isSimulation: a.isSimulation, details: { software_simulation: a.softwareTest } }) }));
  const scope = tagged.filter((a) => a.prov === provenance);
  const bySeverity = { critical: 0, warning: 0, info: 0 };
  const byType: Record<string, number> = {};
  const byDay = new Map<string, { critical: number; warning: number; info: number }>();
  for (const a of scope) {
    bySeverity[a.severity]++;
    byType[a.type] = (byType[a.type] ?? 0) + 1;
    const day = new Date(new Date(a.startedAt).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const e = byDay.get(day) ?? { critical: 0, warning: 0, info: 0 };
    e[a.severity]++; byDay.set(day, e);
  }
  const resolvedDurations = scope.filter((a) => a.resolvedAt).map((a) => Date.parse(a.resolvedAt!) - Date.parse(a.startedAt));
  const ackTimes = scope.filter((a) => a.firstAckAt).map((a) => Math.max(0, Date.parse(a.firstAckAt!) - Date.parse(a.startedAt)));
  const latest = scope.find((a) => a.severity === "critical") ?? scope[0] ?? null;
  return {
    total: scope.length,
    active: scope.filter((a) => a.status === "active").length,
    resolved: scope.filter((a) => a.status === "resolved").length,
    bySeverity, byType,
    byDay: [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v })),
    duration: { n: resolvedDurations.length, medianMs: median(resolvedDurations), meanMs: mean(resolvedDurations) },
    // practice alerts are acknowledged automatically for the session owner: no timing for practice
    ack: provenance === "practice" ? null : {
      n: scope.length, acknowledged: ackTimes.length, unacknowledged: scope.length - ackTimes.length,
      medianMs: median(ackTimes), meanMs: mean(ackTimes), maxMs: ackTimes.length ? Math.max(...ackTimes) : null,
    },
    latest: latest ? { type: latest.type, severity: latest.severity, status: latest.status, startedAt: latest.startedAt, resolvedAt: latest.resolvedAt } : null,
    other: { testMode: tagged.filter((a) => a.prov === "test_mode").length, practice: tagged.filter((a) => a.prov === "practice").length,
             real: tagged.filter((a) => a.prov === "real").length },
  };
}

/** Everything the Analytics page, Overview, Device page and report need for one period. */
export async function householdAnalytics(user: Admin, range: AnalyticsRange, requested?: DataSource) {
  const hid = user.membership.householdId;
  // The heavy parts (sensor series, coverage) scan the period's readings. They run as separate
  // transactions in parallel (each as role `authenticated`, RLS on); the small queries share one.
  // Phase 4.5: householdTx is the caller's own household database in database mode (asUser otherwise);
  // control-plane facts (name, members, push readiness) are read separately there.
  const [devices, household] = databaseTenancy()
    ? await Promise.all([householdTx(user, (tx) => repo.activeDevices(tx, hid)), householdContextSplit(user)])
    : await asUser(user.id, (tx) => Promise.all([repo.activeDevices(tx, hid), repo.householdContext(tx, hid)]));
  const physical = devices.find((d) => d.kind === "physical") ?? null;
  const virtual = devices.find((d) => d.kind === "virtual") ?? null;
  // default: real monitoring data, unless the household only has a practice (virtual) device
  const source: DataSource = requested ?? (!physical && virtual ? "practice" : "physical");
  const device = source === "physical" ? physical : virtual;
  const now = Date.now();

  const lo = physical ? new Date(Math.max(range.from.getTime(), physical.pairedAt ? physical.pairedAt.getTime() : range.from.getTime())) : null;
  const hi = new Date(Math.min(range.to.getTime(), now));
  const G = physical ? evidenceWindowMs("physical", physical.sampleIntervalMs) : 0;
  const measureCoverage = source === "physical" && physical && lo! < hi;
  // Phase 4: physical-device series (hourly or daily buckets) and coverage use hourly rollups for
  // complete, processed hours and raw readings for everything else; 15-minute buckets and practice
  // data stay raw. ANALYTICS_ROLLUPS=off selects the Phase 3 raw reference path.
  const useRollups = rollupsEnabled();
  const hybridSeries = useRollups && device?.kind === "physical" && range.bucket !== "15 minutes";
  const [series, c, [alerts, outcomes, readiness, commands]] = await Promise.all([
    device ? householdTx(user, (tx) => (hybridSeries ? hybridSensorSeries(tx, hid, device.id, range, now) : repo.sensorSeries(tx, hid, device, range))) : Promise.resolve(null),
    measureCoverage ? householdTx(user, (tx) => (useRollups ? hybridCoverage(tx, hid, physical!.id, lo!, hi, G, now) : repo.coverage(tx, hid, physical!.id, lo!, hi, G))) : Promise.resolve(null),
    databaseTenancy()
      ? Promise.all([
          householdTx(user, (tx) => Promise.all([repo.alertsInRange(tx, hid, range), repo.notificationOutcomes(tx, hid, range),
            repo.commandsInRange(tx, hid, range, source === "practice", 100, (ids) => memberNames(user, ids))])),
          asUser(user.id, (tx) => repo.notificationReadiness(tx, hid)),
        ]).then(([[a, o, c], r]) => [a, o, r, c] as const)
      : asUser(user.id, (tx) => Promise.all([
          repo.alertsInRange(tx, hid, range),
          repo.notificationOutcomes(tx, hid, range),
          repo.notificationReadiness(tx, hid),
          repo.commandsInRange(tx, hid, range, source === "practice", 100),
        ])),
  ]);

  // Coverage: physical devices only, from max(period start, pairing) to min(period end, now).
  let coverage: null | { reason: "practice" | "no_device" | "not_paired_in_period" } | {
    reason: null; from: string; to: string; evidenceWindowMs: number; totalMs: number; connectedMs: number; monitoredMs: number;
    connectedPct: number | null; monitoredPct: number | null; readingsUsed: number; interruptions: number; longestGapMs: number | null;
    gapMs: number; gaps: { from: string; to: string; ms: number }[]; daily: { day: string; totalMs: number; connectedMs: number; monitoredMs: number; pct: number | null }[];
  } = null;
  if (source === "practice") coverage = { reason: "practice" };
  else if (!physical) coverage = { reason: "no_device" };
  else if (!c) coverage = { reason: "not_paired_in_period" };
  else {
    const totalMs = hi.getTime() - lo!.getTime();
    coverage = {
      reason: null, from: lo!.toISOString(), to: hi.toISOString(), evidenceWindowMs: G, totalMs,
      connectedMs: c.connectedMs, monitoredMs: c.monitoredMs,
      connectedPct: percent(c.connectedMs, totalMs), monitoredPct: percent(c.monitoredMs, totalMs), readingsUsed: c.readingsUsed,
      interruptions: c.interruptions, longestGapMs: c.gaps[0]?.ms ?? null, gapMs: c.gapMs,
      gaps: c.gaps, daily: c.daily.map((d) => ({ ...d, pct: percent(d.monitoredMs, d.totalMs) })),
    };
  }

  const counts = (st: string, ch = "push") => outcomes.filter((o) => o.channel === ch && o.status === st).reduce((a, o) => a + o.n, 0);
  const reasons = new Map<string, number>();
  for (const o of outcomes.filter((o) => o.channel === "push" && (o.status === "skipped" || o.status === "failed"))) {
    const k = o.status === "failed" ? "provider_error" : skipReason(o.detail);
    reasons.set(k, (reasons.get(k) ?? 0) + o.n);
  }
  const pushAttempts = counts("sent") + counts("failed");

  const cmdByStatus: Record<string, number> = {};
  for (const c of commands) cmdByStatus[c.status] = (cmdByStatus[c.status] ?? 0) + 1;

  return {
    generatedAt: new Date(now).toISOString(),
    household,
    range: { preset: range.preset, from: range.from.toISOString(), to: range.to.toISOString(), bucket: range.bucket },
    source,
    available: { physical: !!physical, practice: !!virtual },
    device: device ? {
      name: device.name, serial: maskSerial(device.serial), kind: device.kind, pairedAt: device.pairedAt?.toISOString() ?? null,
      lastSeenAt: device.lastSeenAt?.toISOString() ?? null, firmware: device.firmware, sampleIntervalMs: device.sampleIntervalMs,
      uploadIntervalMs: uploadIntervalMs(device.kind, device.sampleIntervalMs), evidenceWindowMs: evidenceWindowMs(device.kind, device.sampleIntervalMs),
      online: device.kind === "physical" ? device.systemStatus !== "OFFLINE" && !isStale(device.lastSeenAt?.toISOString() ?? null, uploadIntervalMs("physical", device.sampleIntervalMs), now) : null,
      valveValidated: device.valveValidated, sensorsValid: { mq6: device.mq6Valid, mq2: device.mq2Valid, dht: device.dhtValid },
      thresholds: device.mq6Threshold !== null && device.mq2Threshold !== null
        ? { mq6: device.mq6Threshold, mq2: device.mq2Threshold, mq6Baseline: device.mq6Baseline, mq2Baseline: device.mq2Baseline } : null,
    } : null,
    sensor: { buckets: series?.buckets ?? [], summary: series?.summary ?? null },
    coverage,
    // where the figures came from: hourly summaries, raw readings, or both (shown with the charts)
    aggregation: {
      series: series && "info" in series ? (series.info as AggregationInfo) : { mode: "raw", rolledHours: 0, rawHours: 0, pendingHours: 0, backfillComplete: false } satisfies AggregationInfo,
      coverage: c && "info" in c ? (c.info as AggregationInfo) : null,
    },
    alerts: alertStats(alerts, source === "practice" ? "practice" : "real"),
    notifications: {
      pushConfigured: pushReady(),
      push: { accepted: counts("sent"), failed: counts("failed"), skipped: counts("skipped"), attempts: pushAttempts,
              acceptedPct: percent(counts("sent"), pushAttempts) },
      inApp: counts("sent", "in_app"),
      reasons: [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n),
      readiness,
    },
    commands: { total: commands.length, byStatus: cmdByStatus, recent: commands.slice(0, 50), simulated: source === "practice",
                valveValidated: physical?.valveValidated ?? false },
  };
}
export type HouseholdAnalytics = Awaited<ReturnType<typeof householdAnalytics>>;

export async function householdActivity(user: Admin, filter: repo.ActivityFilter, cursor: { at: string; id: number } | null) {
  if (databaseTenancy()) return mergedActivity(user, filter, cursor);
  return asUser(user.id, (tx) => repo.activityPage(tx, user.membership.householdId, filter, cursor));
}
