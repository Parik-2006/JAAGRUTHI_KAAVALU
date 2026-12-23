/** Pure helpers for combining hourly rollups with raw readings (no I/O). Used by the analytics
 *  repository and unit-tested against coverageFromTimes() and the raw SQL reference.
 *  Definitions: docs/database/AGGREGATION_METRIC_EQUIVALENCE.md.
 *
 *  Time units: hour keys and ranges are epoch milliseconds; reading times inside a piece are epoch
 *  SECONDS as float (the same date_part('epoch') values the SQL uses, microsecond precision). */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
const IST_S = 19_800;
/** IST-aligned origin used by every date_bin in the analytics SQL ("2000-01-01 00:00+05:30"). */
export const ORIGIN_MS = Date.UTC(2000, 0, 1) - IST_S * 1000;

export const binStart = (ms: number, sizeMs: number) => ORIGIN_MS + Math.floor((ms - ORIGIN_MS) / sizeMs) * sizeMs;
export const hourFloor = (ms: number) => binStart(ms, HOUR_MS);
export const hourCeil = (ms: number) => { const f = hourFloor(ms); return f === ms ? ms : f + HOUR_MS; };

/** Per-hour coverage summary: from a stored rollup or summarised from raw on the fly (same SQL). */
export type HourPiece = {
  hourStart: number; n: number; firstT: number; lastT: number; lastOk: boolean;
  connS: number; monS: number; gaps: [number, number][];
};

/** Per-hour sensor statistics (sums and counts, never averages, so periods combine exactly).
 *  tSum and hSum are exact integer centi-units (degrees C x 100, % RH x 100). */
export type HourStats = {
  hourStart: number; n: number; valid: number; testMode: number; lastMs: number;
  mq6Min: number | null; mq6Max: number | null; mq6Sum: number | null; mq6N: number;
  mq2Min: number | null; mq2Max: number | null; mq2Sum: number | null; mq2N: number;
  tMin: number | null; tMax: number | null; tSum: number | null; tN: number;
  hMin: number | null; hMax: number | null; hSum: number | null; hN: number;
};

export type Range = [number, number];

/** Merges touching or overlapping [start, end) ranges. */
export function mergeRanges(rs: Range[]): Range[] {
  const s = rs.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const r of s) {
    const last = out.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Decides, hour by hour, where [start, end) is read from.
 * An hour may come from rollups only when it is entirely inside [innerFrom, innerTo), complete
 * (ends at or before `now`), not marked dirty, and inside history covered by the trigger or the
 * backfill (hour >= enqueuedFrom). `usable(hour)` adds caller rules (for coverage: the stored
 * evidence window must equal the current one). An eligible hour without a stored row had no
 * readings. Everything else (partial head/tail hours, the current hour, dirty or unprocessed
 * hours) is read raw, returned as merged ranges.
 */
export function planHours(o: {
  start: number; end: number; innerFrom: number; innerTo: number; now: number;
  enqueuedFrom: number; dirty: Set<number>; usable?: (hour: number) => boolean;
}) {
  const A = hourCeil(Math.max(o.innerFrom, o.start));
  const B = Math.min(hourFloor(Math.min(o.innerTo, o.end)), hourFloor(o.now));
  const rolled: number[] = [];
  const raw: Range[] = [];
  if (A >= B) return { rolled, raw: mergeRanges([[o.start, o.end]]) };
  raw.push([o.start, A]);
  for (let h = A; h < B; h += HOUR_MS) {
    const ok = h >= o.enqueuedFrom && !o.dirty.has(h) && (o.usable ? o.usable(h) : true);
    if (ok) rolled.push(h); else raw.push([h, h + HOUR_MS]);
  }
  raw.push([B, o.end]);
  return { rolled, raw: mergeRanges(raw) };
}

/**
 * Coverage over [lo, hi) from hour pieces in time order (same definition as
 * repository.coverage(): reading t covers [t, min(next, t + G, hi)) clipped to [lo, hi);
 * "monitored" when both gas sensors were valid at t; gaps are uncovered stretches >= 1 s, including
 * the leading one; IST-day breakdown splits segments at IST midnight).
 * Pieces carry only their internal pairs; the link from a piece's last reading to the next
 * piece's first reading is computed here, so neighbouring hours never need recomputation.
 */
export function stitchCoverage(pieces: HourPiece[], loMs: number, hiMs: number, G: number) {
  const lo = loMs / 1000, hi = hiMs / 1000;
  const sorted = [...pieces].sort((a, b) => a.hourStart - b.hourStart);
  const measured = new Map<number, { c: number; m: number }>();
  const dayKey = (s: number) => Math.floor((s + IST_S) / 86_400);
  const add = (idx: number, c: number, m: number) => { const v = measured.get(idx) ?? { c: 0, m: 0 }; v.c += c; v.m += m; measured.set(idx, v); };
  const addSplit = (s: number, e: number, ok: boolean) => {
    while (e > s) {
      const idx = dayKey(s);
      const b = (idx + 1) * 86_400 - IST_S;
      const seg = Math.min(e, b) - s;
      add(idx, seg, ok ? seg : 0);
      s = Math.min(e, b);
    }
  };
  const gaps: { gs: number; ge: number }[] = [];
  let n = 0, first = Infinity;
  let prev: { t: number; ok: boolean } | null = null;
  const link = (p: { t: number; ok: boolean }, next: number) => {
    const s = Math.max(p.t, lo), e = Math.min(next, p.t + G, hi);
    if (e > s) addSplit(s, e, p.ok);
    const gs = Math.max(p.t + G, lo), ge = Math.min(next, hi);
    if (ge - gs >= 1) gaps.push({ gs, ge });
  };
  for (const p of sorted) {
    if (p.n <= 0) continue;
    n += p.n; first = Math.min(first, p.firstT);
    if (prev) link(prev, p.firstT);
    // A piece wholly outside [lo, hi) (a look-back hour) only links its last reading forward: its
    // internal coverage and gaps lie outside the measured window. Pieces that straddle lo or hi must
    // already be clipped (raw summaries are; stored rollups are only used for hours inside).
    const outside = p.hourStart + HOUR_MS <= loMs || p.hourStart >= hiMs;
    if (!outside) {
      if (p.connS > 0 || p.monS > 0) add(dayKey(Math.max(p.hourStart / 1000, lo)), p.connS, p.monS);
      for (const [gs, ge] of p.gaps) gaps.push({ gs, ge });
    }
    prev = { t: p.lastT, ok: p.lastOk };
  }
  if (prev) link(prev, Infinity);
  const firstCover = Math.min(first, hi);
  if (firstCover - lo >= 1) gaps.push({ gs: lo, ge: firstCover });
  gaps.sort((a, b) => b.ge - b.gs - (a.ge - a.gs) || a.gs - b.gs);
  const ISTMS = IST_S * 1000;
  const daily: { day: string; totalMs: number; connectedMs: number; monitoredMs: number }[] = [];
  for (let d = Math.floor((loMs + ISTMS) / DAY_MS) * DAY_MS - ISTMS; d < hiMs; d += DAY_MS) {
    const v = measured.get(Math.round((d + ISTMS) / DAY_MS));
    daily.push({ day: new Date(d).toISOString(), totalMs: Math.min(d + DAY_MS, hiMs) - Math.max(d, loMs),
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

const minN = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
const maxN = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
const sumN = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

/** Combines per-hour statistics into chart buckets of `bucketMs` (>= 1 hour, IST-aligned) over
 *  [from, to), including empty buckets (n = 0, values null), plus the period summary. Same output
 *  as repository.sensorSeries(). */
export function bucketize(hours: HourStats[], from: number, to: number, bucketMs: number) {
  const acc = new Map<number, HourStats>();
  for (const h of hours) {
    const k = binStart(h.hourStart, bucketMs);
    const a = acc.get(k);
    if (!a) { acc.set(k, { ...h, hourStart: k }); continue; }
    a.n += h.n; a.valid += h.valid; a.testMode += h.testMode; a.lastMs = Math.max(a.lastMs, h.lastMs);
    a.mq6Min = minN(a.mq6Min, h.mq6Min); a.mq6Max = maxN(a.mq6Max, h.mq6Max); a.mq6Sum = sumN(a.mq6Sum, h.mq6Sum); a.mq6N += h.mq6N;
    a.mq2Min = minN(a.mq2Min, h.mq2Min); a.mq2Max = maxN(a.mq2Max, h.mq2Max); a.mq2Sum = sumN(a.mq2Sum, h.mq2Sum); a.mq2N += h.mq2N;
    a.tMin = minN(a.tMin, h.tMin); a.tMax = maxN(a.tMax, h.tMax); a.tSum = sumN(a.tSum, h.tSum); a.tN += h.tN;
    a.hMin = minN(a.hMin, h.hMin); a.hMax = maxN(a.hMax, h.hMax); a.hSum = sumN(a.hSum, h.hSum); a.hN += h.hN;
  }
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const avg = (sum: number | null, n: number) => (n ? r1((sum ?? 0) / n) : null);
  const avgC = (sumC: number | null, n: number) => (n ? r1((sumC ?? 0) / 100 / n) : null);
  const buckets = [];
  for (let b = binStart(from, bucketMs); b < to; b += bucketMs) {
    const x = acc.get(b);
    buckets.push({
      at: new Date(b).toISOString(), n: x?.n ?? 0, valid: x?.valid ?? 0, testMode: x?.testMode ?? 0,
      mq6Max: x?.mq6Max ?? null, mq6Min: x?.mq6Min ?? null, mq6Avg: x ? avg(x.mq6Sum, x.mq6N) : null,
      mq2Max: x?.mq2Max ?? null, mq2Min: x?.mq2Min ?? null, mq2Avg: x ? avg(x.mq2Sum, x.mq2N) : null,
      tMin: x?.tMin ?? null, tMax: x?.tMax ?? null, tAvg: x ? avgC(x.tSum, x.tN) : null,
      hMin: x?.hMin ?? null, hMax: x?.hMax ?? null, hAvg: x ? avgC(x.hSum, x.hN) : null,
    });
  }
  const all = [...acc.values()];
  const tot = (f: (h: HourStats) => number) => all.reduce((a, h) => a + f(h), 0);
  const ext = (f: (h: HourStats) => number | null, g: (...v: number[]) => number) => {
    const v = all.map(f).filter((x): x is number => x !== null);
    return v.length ? g(...v) : null;
  };
  const stat = (min: (h: HourStats) => number | null, max: (h: HourStats) => number | null, sum: (h: HourStats) => number | null, n: (h: HourStats) => number, centi = false) =>
    ({ min: ext(min, Math.min), max: ext(max, Math.max), avg: (centi ? avgC : avg)(all.reduce<number | null>((a, h) => sumN(a, sum(h)), null), tot(n)) });
  const lastMs = all.length ? Math.max(...all.map((h) => h.lastMs)) : null;
  return {
    buckets,
    totals: {
      readings: tot((h) => h.n), validGas: tot((h) => h.valid), validEnv: tot((h) => h.tN),
      mq6: stat((h) => h.mq6Min, (h) => h.mq6Max, (h) => h.mq6Sum, (h) => h.mq6N),
      mq2: stat((h) => h.mq2Min, (h) => h.mq2Max, (h) => h.mq2Sum, (h) => h.mq2N),
      t: stat((h) => h.tMin, (h) => h.tMax, (h) => h.tSum, (h) => h.tN, true),
      h: stat((h) => h.hMin, (h) => h.hMax, (h) => h.hSum, (h) => h.hN, true),
      lastReadingAt: lastMs === null ? null : new Date(lastMs).toISOString(),
    },
  };
}
