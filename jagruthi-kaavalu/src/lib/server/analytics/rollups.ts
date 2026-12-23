import "server-only";
import type { Tx } from "../db";
import type { AnalyticsRange } from "@/lib/domain/analytics";
import { HOUR_MS, bucketize, hourCeil, hourFloor, planHours, stitchCoverage, type HourPiece, type HourStats, type Range } from "@/lib/domain/rollup";

/* Phase 4 hybrid analytics reads (docs/architecture/HOURLY_ROLLUP_IMPLEMENTATION.md).
 * Same rules as repository.ts: runs as role `authenticated` (RLS on), household id from the
 * server-side membership, bounded by the period. Complete, clean, processed hours come from
 * public.sensor_hourly; every other hour (partial period edges, the current hour, hours awaiting
 * (re)aggregation, history not yet backfilled) is summarised from raw readings by the SAME SQL
 * function the worker uses (public.sensor_hour_summaries). ANALYTICS_ROLLUPS=off restores the
 * Phase 3 raw-only path (the reference implementation). */

export const rollupsEnabled = () => process.env.ANALYTICS_ROLLUPS !== "off";

export type AggregationInfo = { mode: "hybrid" | "raw"; rolledHours: number; rawHours: number; pendingHours: number; backfillComplete: boolean };

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const STAT_COLS = (tx: Tx) => tx`readings, valid_gas, device_test, mq6_min, mq6_max, mq6_sum::float8 mq6_sum, mq6_n, mq2_min, mq2_max, mq2_sum::float8 mq2_sum, mq2_n,
  t_min::float8 t_min, t_max::float8 t_max, (t_sum * 100)::float8 t_sum, t_n, h_min::float8 h_min, h_max::float8 h_max, (h_sum * 100)::float8 h_sum, h_n,
  date_part('epoch', first_at) first_t, date_part('epoch', last_at) last_t, last_at, last_ok, connected_s, monitored_s, gaps`;

function toStats(h: number, x: Row): HourStats {
  return {
    hourStart: h, n: Number(x.readings), valid: Number(x.valid_gas), testMode: Number(x.device_test), lastMs: new Date(x.last_at as string).getTime(),
    mq6Min: num(x.mq6_min), mq6Max: num(x.mq6_max), mq6Sum: num(x.mq6_sum), mq6N: Number(x.mq6_n),
    mq2Min: num(x.mq2_min), mq2Max: num(x.mq2_max), mq2Sum: num(x.mq2_sum), mq2N: Number(x.mq2_n),
    tMin: num(x.t_min), tMax: num(x.t_max), tSum: num(x.t_sum), tN: Number(x.t_n),
    hMin: num(x.h_min), hMax: num(x.h_max), hSum: num(x.h_sum), hN: Number(x.h_n),
  };
}
function toPiece(h: number, x: Row): HourPiece {
  return {
    hourStart: h, n: Number(x.readings), firstT: Number(x.first_t), lastT: Number(x.last_t), lastOk: !!x.last_ok,
    connS: Number(x.connected_s), monS: Number(x.monitored_s), gaps: (x.gaps as [number, number][]) ?? [],
  };
}

/** Stored rollups, dirty marks and backfill progress for one device over hours [a, b). */
async function storedHours(tx: Tx, hid: string, deviceId: string, a: number, b: number) {
  const [st] = await tx`select date_part('epoch', backfill_enqueued_from) * 1000 as ef from public.rollup_state where id = 1`;
  if (!st || b <= a) return { enqueuedFrom: st ? Number(st.ef) : Infinity, dirty: new Set<number>(), rows: new Map<number, Row & { window: number }>() };
  const lo = new Date(a), hi = new Date(b);
  const dirty = await tx`select date_part('epoch', hour_start) * 1000 h from public.sensor_hourly_dirty
    where device_id = ${deviceId} and household_id = ${hid} and hour_start >= ${lo} and hour_start < ${hi}`;
  const rows = await tx`select date_part('epoch', hour_start) * 1000 h, evidence_window_s, ${STAT_COLS(tx)} from public.sensor_hourly
    where device_id = ${deviceId} and household_id = ${hid} and hour_start >= ${lo} and hour_start < ${hi}`;
  return {
    enqueuedFrom: Number(st.ef),
    dirty: new Set(dirty.map((d) => Number(d.h))),
    rows: new Map(rows.map((r) => [Number(r.h), Object.assign(r, { window: Number(r.evidence_window_s) })])),
  };
}

/** Raw readings in the given ranges, summarised per IST hour with clipping to [lo, hi). */
async function rawHours(tx: Tx, hid: string, deviceId: string, ranges: Range[], windowS: number, lo: number | null, hi: number | null) {
  if (!ranges.length) return [];
  await tx`select set_config('work_mem', '64MB', true)`;
  const starts = ranges.map(([a]) => new Date(a).toISOString()), ends = ranges.map(([, b]) => new Date(b).toISOString());
  const rows = await tx`select date_part('epoch', s.hour_start) * 1000 h,
      s.readings, s.valid_gas, s.device_test, s.mq6_min, s.mq6_max, s.mq6_sum::float8 mq6_sum, s.mq6_n, s.mq2_min, s.mq2_max, s.mq2_sum::float8 mq2_sum, s.mq2_n,
      s.t_min::float8 t_min, s.t_max::float8 t_max, (s.t_sum * 100)::float8 t_sum, s.t_n, s.h_min::float8 h_min, s.h_max::float8 h_max, (s.h_sum * 100)::float8 h_sum, s.h_n,
      date_part('epoch', s.first_at) first_t, date_part('epoch', s.last_at) last_t, s.last_at, s.last_ok, s.connected_s, s.monitored_s, s.gaps
    from unnest(${starts}::timestamptz[], ${ends}::timestamptz[]) g(a, b)
    cross join lateral public.sensor_hour_summaries(${deviceId}::uuid, ${hid}::uuid, g.a, g.b, ${windowS}::int,
      ${lo === null ? "-infinity" : new Date(lo).toISOString()}::timestamptz, ${hi === null ? "infinity" : new Date(hi).toISOString()}::timestamptz) s`;
  return rows.map((r) => ({ h: Number(r.h), r }));
}

const hoursIn = (rs: Range[]) => rs.reduce((a, [s, e]) => a + Math.max(0, hourCeil(e) - hourFloor(s)) / HOUR_MS, 0);

/** Sensor series and period summary for a physical device, hourly or daily buckets. Same output as
 *  repository.sensorSeries(); latest valid readings use the same index-backed LIMIT 1 lookups. */
export async function hybridSensorSeries(tx: Tx, hid: string, deviceId: string, r: AnalyticsRange, now = Date.now()) {
  const from = r.from.getTime(), to = r.to.getTime();
  const s = await storedHours(tx, hid, deviceId, hourCeil(from), Math.min(hourFloor(to), hourFloor(now)));
  const plan = planHours({ start: from, end: to, innerFrom: from, innerTo: to, now, enqueuedFrom: s.enqueuedFrom, dirty: s.dirty });
  const hours: HourStats[] = [];
  for (const h of plan.rolled) { const row = s.rows.get(h); if (row) hours.push(toStats(h, row)); }
  for (const { h, r: row } of await rawHours(tx, hid, deviceId, plan.raw, 90, null, null)) hours.push(toStats(h, row));
  const { buckets, totals } = bucketize(hours, from, to, r.bucketMs);
  const [gas] = await tx`select sampled_at, mq6_adc, mq2_adc from public.sensor_readings
    where device_id = ${deviceId} and household_id = ${hid} and mq6_valid and mq2_valid and sampled_at < ${r.to} order by sampled_at desc limit 1`;
  const [env] = await tx`select sampled_at, temperature_celsius::float t, humidity_percent::float h from public.sensor_readings
    where device_id = ${deviceId} and household_id = ${hid} and dht22_valid and temperature_celsius is not null and sampled_at < ${r.to} order by sampled_at desc limit 1`;
  const summary = {
    ...totals,
    latestGas: gas ? { at: new Date(gas.sampled_at).toISOString(), mq6: gas.mq6_adc as number, mq2: gas.mq2_adc as number } : null,
    latestEnv: env ? { at: new Date(env.sampled_at).toISOString(), t: env.t as number, h: env.h as number } : null,
  };
  const info: AggregationInfo = { mode: "hybrid", rolledHours: plan.rolled.length, rawHours: hoursIn(plan.raw), pendingHours: s.dirty.size,
    backfillComplete: s.enqueuedFrom === -Infinity };
  return { buckets, summary, info };
}

/** Coverage over [lo, hi) for a physical device, same output as repository.coverage(). Forces the
 *  raw path when G is an hour or longer (a reading's evidence would span whole hours). */
export async function hybridCoverage(tx: Tx, hid: string, deviceId: string, lo: Date, hi: Date, G: number, now = Date.now()) {
  const Gs = Math.min(Math.round(G / 1000), 86_399);
  const l = lo.getTime(), h = hi.getTime();
  const s = Gs >= 3600 ? null : await storedHours(tx, hid, deviceId, hourCeil(l), hourFloor(h));
  const plan = s
    ? planHours({ start: l - Gs * 1000, end: h, innerFrom: l, innerTo: h, now, enqueuedFrom: s.enqueuedFrom, dirty: s.dirty,
        usable: (hr) => { const row = s.rows.get(hr); return !row || row.window === Gs; } })
    : { rolled: [] as number[], raw: [[l - Gs * 1000, h]] as Range[] };
  const pieces: HourPiece[] = [];
  if (s) for (const hr of plan.rolled) { const row = s.rows.get(hr); if (row) pieces.push(toPiece(hr, row)); }
  for (const { h: hr, r: row } of await rawHours(tx, hid, deviceId, plan.raw, Gs, l, h)) pieces.push(toPiece(hr, row));
  const result = stitchCoverage(pieces, l, h, Gs);
  const info: AggregationInfo = { mode: s ? "hybrid" : "raw", rolledHours: plan.rolled.length, rawHours: hoursIn(plan.raw),
    pendingHours: s?.dirty.size ?? 0, backfillComplete: s ? s.enqueuedFrom === -Infinity : false };
  return { ...result, info };
}
