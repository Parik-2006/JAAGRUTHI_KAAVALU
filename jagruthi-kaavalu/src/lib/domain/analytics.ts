/** Pure analytics helpers shared by the server repository, API, UI and tests (no I/O).
 *  Metric definitions: docs/database/ANALYTICS_METRIC_DEFINITIONS.md. */
import { staleAfterMs } from "./status";

/** Household timezone for day boundaries and display (stored timestamps stay UTC). */
export const HOUSEHOLD_TZ = "Asia/Kolkata";
const IST_OFFSET_MS = 5.5 * 3600_000;
export const MAX_RANGE_DAYS = 31;

export type Preset = "24h" | "7d" | "30d" | "custom";
export type Bucket = "15 minutes" | "1 hour" | "1 day";
export type AnalyticsRange = { preset: Preset; from: Date; to: Date; bucket: Bucket; bucketMs: number };
export type RangeError = "RANGE_INVALID" | "RANGE_TOO_LONG" | "RANGE_IN_FUTURE";

const BUCKET_MS: Record<Bucket, number> = { "15 minutes": 900_000, "1 hour": 3_600_000, "1 day": 86_400_000 };

/** Buckets keep every chart at <= ~200 points: <= 26 h -> 15 min, <= 8 days -> 1 h, longer -> 1 day. */
export function bucketFor(spanMs: number): Bucket {
  if (spanMs <= 26 * 3600_000) return "15 minutes";
  if (spanMs <= 8 * 86_400_000) return "1 hour";
  return "1 day";
}

/** IST midnight (as a UTC instant) of the IST calendar date "YYYY-MM-DD". */
export function istMidnight(date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(utc)) return null;
  const d = new Date(utc - IST_OFFSET_MS);
  // reject impossible dates such as 2026-02-31 (Date.parse would roll them over)
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) === date ? d : null;
}

/** The IST calendar date ("YYYY-MM-DD") of an instant. */
export const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * Parses a reporting period. Half-open interval [from, to).
 * Presets end "now". Custom ranges are whole IST days: from = IST midnight of `from`,
 * to = IST midnight after `to` (the end date is included), capped at now, at most 31 days.
 */
export function parseRange(input: { range?: string | null; from?: string | null; to?: string | null }, now = new Date()):
  { ok: true; value: AnalyticsRange } | { ok: false; error: RangeError } {
  const preset = (input.range ?? "7d") as Preset;
  let from: Date, to: Date;
  if (preset === "24h" || preset === "7d" || preset === "30d") {
    to = now;
    from = new Date(now.getTime() - (preset === "24h" ? 1 : preset === "7d" ? 7 : 30) * 86_400_000);
  } else if (preset === "custom") {
    const a = input.from ? istMidnight(input.from) : null;
    const bStart = input.to ? istMidnight(input.to) : null;
    if (!a || !bStart) return { ok: false, error: "RANGE_INVALID" };
    const b = new Date(bStart.getTime() + 86_400_000);
    if (a.getTime() >= b.getTime()) return { ok: false, error: "RANGE_INVALID" };
    if (a.getTime() > now.getTime()) return { ok: false, error: "RANGE_IN_FUTURE" };
    if (b.getTime() - a.getTime() > MAX_RANGE_DAYS * 86_400_000) return { ok: false, error: "RANGE_TOO_LONG" };
    from = a; to = b.getTime() > now.getTime() ? now : b;
  } else return { ok: false, error: "RANGE_INVALID" };
  const bucket = bucketFor(to.getTime() - from.getTime());
  return { ok: true, value: { preset, from, to, bucket, bucketMs: BUCKET_MS[bucket] } };
}

/** n / d, or null when the denominator is zero (never "0 %" for "no data"). */
export function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}
export const percent = (n: number, d: number, digits = 1): number | null => {
  const r = ratio(n, d);
  return r === null ? null : Math.round(r * 100 * 10 ** digits) / 10 ** digits;
};

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
export function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Upload interval used for staleness, shared with Home (queries.ts) so the dashboard and Home
 *  can never disagree about whether a device is "offline". Virtual devices tick every 2.5 s. */
export function uploadIntervalMs(kind: "physical" | "virtual", sampleIntervalMs: number | null | undefined) {
  return kind === "virtual" ? 2500 : Math.max(10_000, Number(sampleIntervalMs ?? 2500) * 4);
}

/** G: how long one reading counts as evidence of connection/monitoring. Same rule as Home's
 *  "offline" state: max(90 s, 3 x upload interval). */
export function evidenceWindowMs(kind: "physical" | "virtual", sampleIntervalMs: number | null | undefined) {
  return staleAfterMs(uploadIntervalMs(kind, sampleIntervalMs));
}

/** Coverage from reading timestamps (reference implementation; the database computes the same
 *  thing for large datasets). Each reading at t covers [t, min(next reading, t + G)), clipped to
 *  [lo, hi). Returns covered ms and the uncovered gaps (interruptions). */
export function coverageFromTimes(times: number[], lo: number, hi: number, G: number) {
  const ts = [...times].sort((a, b) => a - b).filter((t) => t < hi && t + G > lo);
  let covered = 0;
  const gaps: [number, number][] = [];
  let cursor = lo;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!, next = ts[i + 1] ?? Infinity;
    const s = Math.max(t, lo), e = Math.min(next, t + G, hi);
    if (s > cursor) gaps.push([cursor, s]);
    if (e > s) covered += e - s;
    cursor = Math.max(cursor, e);
  }
  if (hi > cursor) gaps.push([cursor, hi]);
  return { covered, total: Math.max(0, hi - lo), gaps };
}

export type AlertProvenance = "real" | "test_mode" | "practice";
/** Practice alerts come from virtual devices; "test mode" alerts are real devices running a
 *  software-simulated leak in the lab. Only "real" counts towards household incident figures. */
export function alertProvenance(a: { isSimulation: boolean; details?: { software_simulation?: unknown } | null }): AlertProvenance {
  if (a.isSimulation) return "practice";
  return a.details?.software_simulation ? "test_mode" : "real";
}
