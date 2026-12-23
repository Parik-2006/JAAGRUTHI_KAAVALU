import "server-only";
import type { Tx } from "../db";
import type { AnalyticsRange } from "@/lib/domain/analytics";

/* Household analytics queries. Rules for every function here:
 *  - runs inside asUser() (role `authenticated`), so RLS applies; never asService();
 *  - takes the household id from the caller's server-side membership (never from a request);
 *  - is bounded by the reporting period [from, to) and/or a LIMIT;
 *  - aggregates in PostgreSQL and returns small result sets.
 * The functions take a transaction so a future per-household database adapter can supply a
 * different connection without changing callers (docs/architecture/HOUSEHOLD_ANALYTICS_ARCHITECTURE.md). */

/** Bucket origin = IST midnight, so day buckets are Indian calendar days. */
const ORIGIN = "2000-01-01 00:00:00+05:30";

export type DeviceRow = {
  id: string; serial: string; name: string; kind: "physical" | "virtual"; pairedAt: Date | null; lastSeenAt: Date | null;
  firmware: string | null; sampleIntervalMs: number | null; valveValidated: boolean; systemStatus: string | null;
  mq6Threshold: number | null; mq2Threshold: number | null; mq6Baseline: number | null; mq2Baseline: number | null;
  mq6Valid: boolean | null; mq2Valid: boolean | null; dhtValid: boolean | null;
};

export async function activeDevices(tx: Tx, hid: string): Promise<DeviceRow[]> {
  const rows = await tx`select d.id, d.serial, d.name, d.kind, d.paired_at, d.last_seen_at, d.firmware_version, d.valve_hardware_validated,
      s.sample_interval_ms, s.system_status, s.mq6_threshold, s.mq2_threshold, s.mq6_baseline, s.mq2_baseline, s.mq6_valid, s.mq2_valid, s.dht22_valid
    from public.devices d left join public.device_status s on s.device_id = d.id
    where d.household_id = ${hid} and d.state = 'active' order by (d.kind = 'physical') desc`;
  return rows.map((r) => ({
    id: r.id, serial: r.serial, name: r.name, kind: r.kind, pairedAt: r.paired_at, lastSeenAt: r.last_seen_at, firmware: r.firmware_version,
    sampleIntervalMs: r.sample_interval_ms, valveValidated: r.valve_hardware_validated, systemStatus: r.system_status,
    mq6Threshold: r.mq6_threshold, mq2Threshold: r.mq2_threshold, mq6Baseline: r.mq6_baseline, mq2Baseline: r.mq2_baseline,
    mq6Valid: r.mq6_valid, mq2Valid: r.mq2_valid, dhtValid: r.dht22_valid,
  }));
}

/** Household name, demonstration flag, and incidents active RIGHT NOW (any start time, real only),
 *  so a historical period never hides a current emergency. */
export async function householdContext(tx: Tx, hid: string) {
  const [h] = await tx`select h.name, h.is_demonstration,
      (select count(*)::int from public.alert_events a where a.household_id = h.id and a.status = 'active'
         and not a.is_simulation and not coalesce((a.details ->> 'software_simulation')::boolean, false)) active_now
    from public.households h where h.id = ${hid}`;
  return { name: h!.name as string, isDemonstration: h!.is_demonstration as boolean, activeNow: h!.active_now as number };
}

export type SensorBucket = {
  at: string; n: number; valid: number; testMode: number;
  mq6Max: number | null; mq6Min: number | null; mq6Avg: number | null; mq2Max: number | null; mq2Min: number | null; mq2Avg: number | null;
  tMin: number | null; tMax: number | null; tAvg: number | null; hMin: number | null; hMax: number | null; hAvg: number | null;
};

/** Sensor series and period summary from ONE aggregation pass over the period's readings.
 *  - buckets: one row per bucket over the whole period, including empty buckets (n = 0, values
 *    null), so charts show gaps instead of joining across missing data;
 *  - summary: period totals derived from the per-bucket sums and counts (no second scan), plus
 *    the latest valid gas and environment readings (index-backed LIMIT 1 lookups).
 *  Gas statistics use only readings whose sensor was valid; environment statistics only
 *  readings with a valid DHT22. */
export async function sensorSeries(tx: Tx, hid: string, device: DeviceRow, r: AnalyticsRange) {
  const physical = device.kind === "physical";
  const table = physical ? tx`public.sensor_readings` : tx`public.simulation_readings`;
  const scope = physical ? tx`device_id = ${device.id} and household_id = ${hid}` : tx`device_id = ${device.id}`;
  const testMode = physical ? tx`count(*) filter (where data_source = 'REAL_DURING_SOFTWARE_SIM')::int` : tx`0`;
  const rows = await tx`with s as (
      select date_bin(${r.bucket}::interval, sampled_at, ${ORIGIN}::timestamptz) as bucket, count(*)::int n, max(sampled_at) last_at,
        count(*) filter (where mq6_valid and mq2_valid)::int valid, ${testMode} test_mode,
        max(mq6_adc) filter (where mq6_valid) mq6_max, min(mq6_adc) filter (where mq6_valid) mq6_min,
        sum(mq6_adc) filter (where mq6_valid)::float8 mq6_sum, count(*) filter (where mq6_valid)::int mq6_n,
        max(mq2_adc) filter (where mq2_valid) mq2_max, min(mq2_adc) filter (where mq2_valid) mq2_min,
        sum(mq2_adc) filter (where mq2_valid)::float8 mq2_sum, count(*) filter (where mq2_valid)::int mq2_n,
        min(temperature_celsius::float8) filter (where dht22_valid) t_min, max(temperature_celsius::float8) filter (where dht22_valid) t_max,
        (sum(temperature_celsius) filter (where dht22_valid) * 100)::float8 t_sum, count(temperature_celsius) filter (where dht22_valid)::int t_n,
        min(humidity_percent::float8) filter (where dht22_valid) h_min, max(humidity_percent::float8) filter (where dht22_valid) h_max,
        (sum(humidity_percent) filter (where dht22_valid) * 100)::float8 h_sum, count(humidity_percent) filter (where dht22_valid)::int h_n
      from ${table} where ${scope} and sampled_at >= ${r.from} and sampled_at < ${r.to}
      group by 1)
    -- s.* also has a "bucket" column (NULL for empty buckets): name the series column distinctly
    select g.bucket as bucket_start, s.* from generate_series(date_bin(${r.bucket}::interval, ${r.from}::timestamptz, ${ORIGIN}::timestamptz),
                         ${r.to}::timestamptz - interval '1 microsecond', ${r.bucket}::interval) g(bucket)
    left join s on s.bucket = g.bucket order by g.bucket`;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const avg = (sum: number | null, n: number | null) => (n ? r1(sum! / n) : null);
  // temperature and humidity sums are exact integer centi-units (numeric sum x 100), so period
  // totals add exactly and averages round identically on the raw and the hourly-rollup paths
  const avgC = (sumC: number | null, n: number | null) => (n ? r1(sumC! / 100 / n) : null);
  const buckets: SensorBucket[] = rows.map((x) => ({
    at: new Date(x.bucket_start).toISOString(), n: x.n ?? 0, valid: x.valid ?? 0, testMode: x.test_mode ?? 0,
    mq6Max: x.mq6_max, mq6Min: x.mq6_min, mq6Avg: avg(x.mq6_sum, x.mq6_n), mq2Max: x.mq2_max, mq2Min: x.mq2_min, mq2Avg: avg(x.mq2_sum, x.mq2_n),
    tMin: x.t_min, tMax: x.t_max, tAvg: avgC(x.t_sum, x.t_n), hMin: x.h_min, hMax: x.h_max, hAvg: avgC(x.h_sum, x.h_n),
  }));
  // period totals from the bucket aggregates
  const tot = (k: string) => rows.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const ext = (k: string, f: (...v: number[]) => number) => { const v = rows.map((x) => x[k]).filter((v) => v !== null && v !== undefined) as number[]; return v.length ? f(...v) : null; };
  const stat = (p: "mq6" | "mq2" | "t" | "h") => ({ min: ext(`${p}_min`, Math.min), max: ext(`${p}_max`, Math.max),
    avg: (p === "t" || p === "h" ? avgC : avg)(tot(`${p}_sum`), tot(`${p}_n`)) });
  const lastAt = rows.reduce<Date | null>((a, x) => (x.last_at && (!a || x.last_at > a) ? x.last_at : a), null);
  const [gas] = await tx`select sampled_at, mq6_adc, mq2_adc from ${table}
    where ${scope} and mq6_valid and mq2_valid and sampled_at < ${r.to} order by sampled_at desc limit 1`;
  const [env] = await tx`select sampled_at, temperature_celsius::float t, humidity_percent::float h from ${table}
    where ${scope} and dht22_valid and temperature_celsius is not null and sampled_at < ${r.to} order by sampled_at desc limit 1`;
  const summary = {
    readings: tot("n"), validGas: tot("valid"), validEnv: tot("t_n"),
    mq6: stat("mq6"), mq2: stat("mq2"), t: stat("t"), h: stat("h"),
    lastReadingAt: lastAt ? new Date(lastAt).toISOString() : null,
    latestGas: gas ? { at: new Date(gas.sampled_at).toISOString(), mq6: gas.mq6_adc as number, mq2: gas.mq2_adc as number } : null,
    latestEnv: env ? { at: new Date(env.sampled_at).toISOString(), t: env.t as number, h: env.h as number } : null,
  };
  return { buckets, summary };
}

/** Connection and monitoring coverage of a physical device over [lo, hi) (see
 *  coverageFromTimes for the reference definition). Each reading at t covers
 *  [t, min(next reading, t + G, hi)); "monitoring" counts only readings with both gas sensors
 *  valid. Gaps are the uncovered stretches of at least one second (shorter ones are clock
 *  rounding between pairing and the first reading, not interruptions).
 *
 *  One pass: a single lead() window and a single GROUP BY IST day, in float epoch seconds
 *  (date_part -> float8; extract() returns slow numeric). The part of a segment that crosses
 *  IST midnight (at most G < 1 day long) is summed separately and moved to the next day here.
 *  Gaps (≥ 1 s) are collected per day as two float arrays. Benchmarks and plans:
 *  docs/database/ANALYTICS_QUERY_DESIGN.md. */
export async function coverage(tx: Tx, hid: string, deviceId: string, lo: Date, hi: Date, G: number) {
  const Gs = Math.min(Math.round(G / 1000), 86_399);
  const los = lo.getTime() / 1000, his = hi.getTime() / 1000, IST = 19_800;
  // the window sort holds ~40 bytes per reading; keep a month of 2.5 s readings in memory
  await tx`select set_config('work_mem', '64MB', true)`;
  const rows = await tx`
    with r as (
      select date_part('epoch', sampled_at) t, (mq6_valid and mq2_valid) ok, date_part('epoch', lead(sampled_at) over (order by sampled_at, id)) nxt
      from public.sensor_readings
      where device_id = ${deviceId} and household_id = ${hid}
        and sampled_at >= ${lo}::timestamptz - make_interval(secs => ${Gs}) and sampled_at < ${hi}
    ), w as (
      select t, ok, s, e, floor((s + ${IST}) / 86400) idx, (floor((s + ${IST}) / 86400) + 1) * 86400 - ${IST} b,
        greatest(t + ${Gs}, ${los}::float8) gs, least(coalesce(nxt, ${his}::float8), ${his}::float8) ge
      from (select t, ok, nxt, greatest(t, ${los}::float8) s, least(coalesce(nxt, 'Infinity'::float8), t + ${Gs}, ${his}::float8) e from r) z
    )
    select idx, count(*)::int n, min(t) first_t,
      coalesce(sum(greatest(least(e, b) - s, 0)), 0) c1, coalesce(sum(greatest(least(e, b) - s, 0)) filter (where ok), 0) m1,
      coalesce(sum(greatest(e - b, 0)), 0) c2, coalesce(sum(greatest(e - b, 0)) filter (where ok), 0) m2,
      array_agg(gs) filter (where ge - gs >= 1) gs, array_agg(ge) filter (where ge - gs >= 1) ge
    from w group by idx`;
  const DAY = 86_400_000, ISTMS = IST * 1000;
  const measured = new Map<number, { c: number; m: number }>();
  const add = (idx: number, c: number, m: number) => { const k = idx * DAY - ISTMS; const v = measured.get(k) ?? { c: 0, m: 0 }; v.c += c; v.m += m; measured.set(k, v); };
  let n = 0, first = Infinity;
  const gaps: { gs: number; ge: number }[] = [];
  for (const x of rows) {
    n += x.n; first = Math.min(first, x.first_t);
    add(Number(x.idx), x.c1, x.m1);
    if (x.c2 > 0) add(Number(x.idx) + 1, x.c2, x.m2);
    (x.gs as number[] | null)?.forEach((g, i) => gaps.push({ gs: g, ge: (x.ge as number[])[i]! }));
  }
  // leading gap: from the start of the measured span to the first reading (or the whole span)
  const firstCover = Math.min(first, his);
  if (firstCover - los >= 1) gaps.push({ gs: los, ge: firstCover });
  gaps.sort((a, b) => b.ge - b.gs - (a.ge - a.gs) || a.gs - b.gs);
  // every IST day of [lo, hi), including days with no readings at all
  const daily: { day: string; totalMs: number; connectedMs: number; monitoredMs: number }[] = [];
  for (let d = Math.floor((lo.getTime() + ISTMS) / DAY) * DAY - ISTMS; d < hi.getTime(); d += DAY) {
    const v = measured.get(d);
    daily.push({ day: new Date(d).toISOString(), totalMs: Math.min(d + DAY, hi.getTime()) - Math.max(d, lo.getTime()),
      connectedMs: Math.round((v?.c ?? 0) * 1000), monitoredMs: Math.round((v?.m ?? 0) * 1000) });
  }
  return {
    readingsUsed: n,
    connectedMs: daily.reduce((a, d) => a + d.connectedMs, 0), monitoredMs: daily.reduce((a, d) => a + d.monitoredMs, 0),
    interruptions: gaps.length, gapMs: Math.round(gaps.reduce((a, g) => a + (g.ge - g.gs), 0) * 1000),
    gaps: gaps.slice(0, 20).map((g) => ({ from: new Date(g.gs * 1000).toISOString(), to: new Date(g.ge * 1000).toISOString(), ms: Math.round((g.ge - g.gs) * 1000) })),
    daily,
  };
}

export type AlertRow = {
  id: string; type: string; severity: "info" | "warning" | "critical"; status: "active" | "resolved"; isSimulation: boolean; softwareTest: boolean;
  startedAt: string; resolvedAt: string | null; firstAckAt: string | null; ackCount: number; deviceKind: "physical" | "virtual";
};

/** Incidents that started in the period. One alert_events row is one incident: the database
 *  allows a single active alert per device and type, so repeated readings or notifications
 *  never create duplicates. Capped at 1000 rows. */
export async function alertsInRange(tx: Tx, hid: string, r: AnalyticsRange): Promise<AlertRow[]> {
  const rows = await tx`select a.id, a.type, a.severity, a.status, a.is_simulation, a.started_at, a.resolved_at, d.kind,
      coalesce((a.details ->> 'software_simulation')::boolean, false) sw,
      (select min(k.acknowledged_at) from public.alert_acknowledgements k where k.alert_id = a.id) first_ack,
      (select count(*)::int from public.alert_acknowledgements k where k.alert_id = a.id) acks
    from public.alert_events a join public.devices d on d.id = a.device_id
    where a.household_id = ${hid} and a.started_at >= ${r.from} and a.started_at < ${r.to}
    order by a.started_at desc limit 1000`;
  return rows.map((x) => ({
    id: x.id, type: x.type, severity: x.severity, status: x.status, isSimulation: x.is_simulation, softwareTest: x.sw,
    startedAt: new Date(x.started_at).toISOString(), resolvedAt: x.resolved_at ? new Date(x.resolved_at).toISOString() : null,
    firstAckAt: x.first_ack ? new Date(x.first_ack).toISOString() : null, ackCount: x.acks, deviceKind: x.kind,
  }));
}

/** Notification outcomes for real (not practice, not device-test) alerts started in the period. */
export async function notificationOutcomes(tx: Tx, hid: string, r: AnalyticsRange) {
  const rows = await tx`select l.channel, l.status, coalesce(l.detail, '') detail, count(*)::int n
    from public.notification_logs l join public.alert_events a on a.id = l.alert_id
    where l.household_id = ${hid} and a.household_id = ${hid} and a.started_at >= ${r.from} and a.started_at < ${r.to}
      and not a.is_simulation and not coalesce((a.details ->> 'software_simulation')::boolean, false)
    group by 1, 2, 3`;
  return rows.map((x) => ({ channel: x.channel as "in_app" | "push" | "email", status: x.status as "queued" | "sent" | "failed" | "skipped", detail: x.detail as string, n: x.n as number }));
}

/** Per member: live push subscriptions and the push preference (administrator only, via a
 *  SECURITY DEFINER function that returns counts and booleans, never endpoints or keys). */
export async function notificationReadiness(tx: Tx, hid: string) {
  const rows = await tx`select r.user_id, r.active_subscriptions, r.push_enabled, m.role, coalesce(nullif(p.display_name, ''), p.email::text) as name
    from public.household_notification_readiness(${hid}) r
    join public.household_members m on m.user_id = r.user_id and m.household_id = ${hid}
    join public.profiles p on p.id = r.user_id order by (m.role = 'admin') desc, name`;
  return rows.map((x) => ({ userId: x.user_id as string, name: x.name as string, role: x.role as "admin" | "member", subscriptions: x.active_subscriptions as number, pushEnabled: x.push_enabled as boolean }));
}

export type CommandRow = {
  id: string; status: string; isSimulation: boolean; requestedAt: string; deliveredAt: string | null; executedAt: string | null;
  finishedAt: string | null; failureReason: string | null; requester: string | null; alertType: string | null;
  lastAck: null | { reportedStatus: string; accepted: boolean; rejectReason: string | null; valveMode: string | null; at: string };
};

/** Shut-off command history (requests in the period, newest first, at most `limit`). The
 *  requester's name is visible only while they are a household member (RLS on profiles). */
export async function commandsInRange(tx: Tx, hid: string, r: AnalyticsRange, simulation: boolean, limit = 100,
  names?: (ids: string[]) => Promise<Map<string, string | null>>): Promise<CommandRow[]> {
  // Phase 4.5: a household database has no profiles; the caller resolves names in the control plane
  const profileJoin = names ? tx`left join (select null::uuid id, null::text display_name) p on false` : tx`left join public.profiles p on p.id = c.requested_by`;
  const rows = await tx`select c.id, c.status, c.is_simulation, c.requested_at, c.delivered_at, c.executed_at, c.finished_at, c.failure_reason,
      nullif(p.display_name, '') requester, c.requested_by, a.type alert_type,
      k.reported_status, k.accepted, k.reject_reason, k.valve_mode, k.received_at
    from public.device_commands c
    ${profileJoin}
    left join public.alert_events a on a.id = c.alert_id
    left join lateral (select reported_status, accepted, reject_reason, valve_mode, received_at from public.command_acknowledgements k
                       where k.command_id = c.id order by k.id desc limit 1) k on true
    where c.household_id = ${hid} and c.is_simulation = ${simulation} and c.requested_at >= ${r.from} and c.requested_at < ${r.to}
    order by c.requested_at desc limit ${limit}`;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const resolved = names ? await names([...new Set(rows.map((x) => x.requested_by as string | null).filter((x): x is string => !!x))]) : null;
  return rows.map((x) => ({
    id: x.id, status: x.status, isSimulation: x.is_simulation, requestedAt: iso(x.requested_at)!, deliveredAt: iso(x.delivered_at),
    executedAt: iso(x.executed_at), finishedAt: iso(x.finished_at), failureReason: x.failure_reason, requester: resolved ? ((x.requested_by && resolved.get(x.requested_by)) || null) : x.requester, alertType: x.alert_type,
    lastAck: x.reported_status ? { reportedStatus: x.reported_status, accepted: x.accepted, rejectReason: x.reject_reason, valveMode: x.valve_mode, at: iso(x.received_at)! } : null,
  }));
}

export const ACTIVITY_FILTERS = ["all", "family", "device", "admin", "security"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

/** Phase 4.5 (database mode): the raw audit rows of one database for the household activity page, no
 *  profile join (names are resolved in the control plane). `cond` is the activity filter. */
export async function activityRows(tx: Tx, hid: string, filter: ActivityFilter, after: { at: string; id: number | null; inclusive: boolean } | null, limit: number) {
  const cond = activityCondition(tx, filter);
  const keyset = !after ? tx`` : after.id === null
    ? (after.inclusive ? tx`and a.created_at <= ${after.at}::timestamptz` : tx`and a.created_at < ${after.at}::timestamptz`)
    : tx`and (a.created_at, a.id) < (${after.at}::timestamptz, ${after.id})`;
  return tx`select a.id, a.action, a.outcome, a.created_at, a.actor_type, a.actor_id
    from public.audit_logs a where a.household_id = ${hid} and a.action not like 'auth.%' ${cond} ${keyset}
    order by a.created_at desc, a.id desc limit ${limit}`;
}

function activityCondition(tx: Tx, filter: ActivityFilter) {
  return filter === "family" ? tx`and (a.action like 'invitation.%' or a.action like 'member.%' or a.action like 'household.transfer%' or a.action = 'household.admin_seat')`
    : filter === "device" ? tx`and (a.action like 'device.%' or a.action like 'command.%' or a.action like 'simulation.%')`
    : filter === "admin" ? tx`and a.action like 'household.%'`
    : filter === "security" ? tx`and (a.outcome = 'rejected' or a.action like 'household.transfer%' or a.action in ('member.remove', 'invitation.revoke', 'invitation.regenerate', 'device.unpair', 'household.archive'))`
    : tx``;
}

/** Household audit timeline, newest first, keyset-paginated on (created_at, id). */
export async function activityPage(tx: Tx, hid: string, filter: ActivityFilter, cursor: { at: string; id: number } | null, pageSize = 30) {
  const cond = activityCondition(tx, filter);
  const after = cursor ? tx`and (a.created_at, a.id) < (${cursor.at}::timestamptz, ${cursor.id})` : tx``;
  const rows = await tx`select a.id, a.action, a.outcome, a.created_at, a.actor_type, a.target_type, nullif(p.display_name, '') actor_name
    from public.audit_logs a left join public.profiles p on p.id = a.actor_id
    where a.household_id = ${hid} and a.action not like 'auth.%' ${cond} ${after}
    order by a.created_at desc, a.id desc limit ${pageSize + 1}`;
  const items = rows.slice(0, pageSize).map((x) => ({
    id: Number(x.id), action: x.action as string, outcome: x.outcome as "ok" | "rejected", at: new Date(x.created_at).toISOString(),
    actor: x.actor_type === "device" ? null : (x.actor_name as string | null), byDevice: x.actor_type === "device", bySystem: x.actor_type === "system",
  }));
  const last = items.at(-1);
  return { items, next: rows.length > pageSize && last ? { at: last.at, id: last.id } : null };
}
