import { describe, expect, it } from "vitest";
import { coverageFromTimes } from "@/lib/domain/analytics";
import { DAY_MS, HOUR_MS, ORIGIN_MS, bucketize, hourCeil, hourFloor, mergeRanges, planHours, stitchCoverage, type HourPiece, type HourStats } from "@/lib/domain/rollup";

/* Oracles are independent of the production code:
 *  - coverage: a per-second brute force over an integer-second timeline (which reading covers
 *    each second, from the definition "t covers [t, min(next, t + G))"), plus coverageFromTimes();
 *  - buckets: direct grouping of the raw points. */

const IST = 19_800;
type Pt = { t: number; ok: boolean; mq6: number | null; valid6: boolean; temp: number | null };

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** Builds hour pieces the way the SQL does, but written out longhand: pairs inside one IST hour. */
function pieces(points: Pt[], lo: number, hi: number, G: number): HourPiece[] {
  const byHour = new Map<number, Pt[]>();
  for (const p of points) { const h = hourFloor(p.t * 1000); (byHour.get(h) ?? byHour.set(h, []).get(h)!).push(p); }
  const out: HourPiece[] = [];
  for (const [h, ps] of byHour) {
    ps.sort((a, b) => a.t - b.t);
    let conn = 0, mon = 0; const gaps: [number, number][] = [];
    for (let i = 0; i + 1 < ps.length; i++) {
      const a = ps[i]!, b = ps[i + 1]!;
      const seg = Math.max(0, Math.min(b.t, a.t + G, hi) - Math.max(a.t, lo));
      conn += seg; if (a.ok) mon += seg;
      const gs = Math.max(a.t + G, lo), ge = Math.min(b.t, hi);
      if (ge - gs >= 1) gaps.push([gs, ge]);
    }
    out.push({ hourStart: h, n: ps.length, firstT: ps[0]!.t, lastT: ps.at(-1)!.t, lastOk: ps.at(-1)!.ok, connS: conn, monS: mon, gaps });
  }
  return out;
}

/** Per-second oracle over [lo, hi) (integer seconds). */
function bruteForce(points: Pt[], lo: number, hi: number, G: number) {
  const ps = [...points].sort((a, b) => a.t - b.t);
  let j = -1; let conn = 0, mon = 0;
  const day = new Map<number, { c: number; m: number }>();
  const gaps: [number, number][] = []; let gapStart: number | null = null;
  for (let x = lo; x < hi; x++) {
    while (j + 1 < ps.length && ps[j + 1]!.t <= x) j++;
    const cov = j >= 0 && x < ps[j]!.t + G;
    const d = Math.floor((x + IST) / 86_400);
    const v = day.get(d) ?? { c: 0, m: 0 };
    if (cov) { conn++; v.c++; if (ps[j]!.ok) { mon++; v.m++; } }
    day.set(d, v);
    if (!cov && gapStart === null) gapStart = x;
    if (cov && gapStart !== null) { gaps.push([gapStart, x]); gapStart = null; }
  }
  if (gapStart !== null) gaps.push([gapStart, hi]);
  return { conn, mon, gaps, day };
}

function randomPoints(seed: number, lo: number, hi: number, G: number): Pt[] {
  const r = rng(seed); const pts: Pt[] = [];
  let t = lo - Math.floor(r() * G);
  while (t < hi) {
    // mostly regular readings, sometimes outages longer than G (and occasionally > 1 hour)
    const jump = r() < 0.03 ? Math.floor(G + r() * 5000) : r() < 0.01 ? 4000 + Math.floor(r() * 3000) : 1 + Math.floor(r() * 20);
    t += jump;
    if (t < hi) pts.push({ t, ok: r() > 0.1, mq6: r() < 0.05 ? null : 200 + Math.floor(r() * 300), valid6: r() > 0.1, temp: r() < 0.1 ? null : Math.round((20 + r() * 15) * 100) / 100 });
  }
  return pts;
}

describe("hour arithmetic (IST-aligned)", () => {
  it("hour and day boundaries are IST: 00:00 IST = 18:30 UTC", () => {
    const istMidnight = Date.parse("2026-11-20T18:30:00Z");
    expect(hourFloor(istMidnight + 1)).toBe(istMidnight);
    expect(hourFloor(istMidnight - 1)).toBe(istMidnight - HOUR_MS);
    expect(hourCeil(istMidnight)).toBe(istMidnight);
    expect((istMidnight - ORIGIN_MS) % DAY_MS).toBe(0);
    // a UTC-aligned hour (19:00 UTC) is NOT an IST hour boundary
    expect(hourFloor(Date.parse("2026-11-20T19:00:00Z"))).toBe(istMidnight);
  });
  it("merges touching and overlapping ranges and drops empty ones", () => {
    expect(mergeRanges([[5, 7], [0, 2], [2, 4], [6, 9], [10, 10]])).toEqual([[0, 4], [5, 9]]);
  });
});

describe("planHours", () => {
  const h0 = Date.parse("2026-11-20T18:30:00Z");
  it("partial edges, dirty, unprocessed and current hours are read raw; clean complete hours come from rollups", () => {
    const start = h0 + 20 * 60_000, end = h0 + 5 * HOUR_MS + 10 * 60_000;
    const p = planHours({ start, end, innerFrom: start, innerTo: end, now: h0 + 4.5 * HOUR_MS,
      enqueuedFrom: h0 + 2 * HOUR_MS, dirty: new Set([h0 + 3 * HOUR_MS]) });
    // hour 1 is before the backfill horizon, hour 2 clean, hour 3 dirty, hour 4 is the current hour
    expect(p.rolled).toEqual([h0 + 2 * HOUR_MS]);
    expect(p.raw).toEqual([[start, h0 + 2 * HOUR_MS], [h0 + 3 * HOUR_MS, end]]);
  });
  it("a period inside one hour is entirely raw", () => {
    const p = planHours({ start: h0 + 60_000, end: h0 + 120_000, innerFrom: h0 + 60_000, innerTo: h0 + 120_000, now: h0 + DAY_MS, enqueuedFrom: -Infinity, dirty: new Set() });
    expect(p).toEqual({ rolled: [], raw: [[h0 + 60_000, h0 + 120_000]] });
  });
  it("a caller rule (evidence window mismatch) sends an hour to raw", () => {
    const p = planHours({ start: h0, end: h0 + 3 * HOUR_MS, innerFrom: h0, innerTo: h0 + 3 * HOUR_MS, now: h0 + DAY_MS, enqueuedFrom: -Infinity,
      dirty: new Set(), usable: (h) => h !== h0 + HOUR_MS });
    expect(p.rolled).toEqual([h0, h0 + 2 * HOUR_MS]);
    expect(p.raw).toEqual([[h0 + HOUR_MS, h0 + 2 * HOUR_MS]]);
  });
});

describe("stitchCoverage equals the per-second definition", () => {
  it("hand case: readings at 0/10/20/320 s, 10 s invalid, G = 90 s, [0, 400)", () => {
    const pts: Pt[] = [0, 10, 20, 320].map((t, i) => ({ t: 1_800_000_000 + t, ok: i !== 1, mq6: 1, valid6: true, temp: null }));
    const lo = 1_800_000_000, c = stitchCoverage(pieces(pts, lo, lo + 400, 90), lo * 1000, (lo + 400) * 1000, 90);
    // connected 10 + 10 + 90 + 80 = 190 s; monitored excludes [10, 20): 180 s; one gap [110, 320)
    expect(c.connectedMs).toBe(190_000);
    expect(c.monitoredMs).toBe(180_000);
    expect(c.interruptions).toBe(1);
    expect(c.gaps[0]!.ms).toBe(210_000);
    expect(c.readingsUsed).toBe(4);
  });

  it("a reading's tail crosses an hour and IST midnight without recomputing either hour", () => {
    const mid = Date.parse("2026-11-20T18:30:00Z") / 1000;              // IST midnight
    const pts: Pt[] = [{ t: mid - 30, ok: true, mq6: 1, valid6: true, temp: null }, { t: mid + 200, ok: true, mq6: 1, valid6: true, temp: null }];
    const c = stitchCoverage(pieces(pts, mid - 100, mid + 300, 90), (mid - 100) * 1000, (mid + 300) * 1000, 90);
    // [mid-30, mid+60) split 30 s / 60 s across the two IST days; [mid+200, mid+290) on day 2
    expect(c.daily.map((d) => d.connectedMs)).toEqual([30_000, 150_000]);
    expect(c.gaps.map((g) => g.ms).sort((a, b) => a - b)).toEqual([10_000, 70_000, 140_000]);
  });

  it("no readings: one gap over the whole period, 0 connected", () => {
    const c = stitchCoverage([], 0, 600_000, 90);
    expect(c).toMatchObject({ connectedMs: 0, monitoredMs: 0, interruptions: 1, gapMs: 600_000, readingsUsed: 0 });
  });

  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`randomised fixture ${seed}: totals, gaps and IST days match the brute force and coverageFromTimes`, () => {
      const G = [90, 90, 120, 300, 45, 90][seed - 1]!;
      const lo = Date.parse("2026-11-19T17:00:00Z") / 1000 + seed * 977, hi = lo + 2 * 86_400 + seed * 3_331;
      const pts = randomPoints(seed, lo, hi, G);
      const c = stitchCoverage(pieces(pts, lo, hi, G), lo * 1000, hi * 1000, G);
      const b = bruteForce(pts, lo, hi, G);
      expect(c.connectedMs).toBe(b.conn * 1000);
      expect(c.monitoredMs).toBe(b.mon * 1000);
      expect(c.interruptions).toBe(b.gaps.length);
      expect(c.gapMs).toBe(b.gaps.reduce((a, [s, e]) => a + (e - s), 0) * 1000);
      const longest = [...b.gaps].sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]) || x[0] - y[0]).slice(0, 20);
      expect(c.gaps.map((g) => [Date.parse(g.from) / 1000, Date.parse(g.to) / 1000])).toEqual(longest);
      for (const d of c.daily) {
        const v = b.day.get(Math.floor((Date.parse(d.day) / 1000 + IST) / 86_400)) ?? { c: 0, m: 0 };
        expect([d.connectedMs, d.monitoredMs]).toEqual([v.c * 1000, v.m * 1000]);
      }
      const ref = coverageFromTimes(pts.map((p) => p.t * 1000), lo * 1000, hi * 1000, G * 1000);
      expect(c.connectedMs).toBe(ref.covered);
      expect(c.interruptions).toBe(ref.gaps.length);
    });
  }
});

describe("bucketize equals direct grouping of raw points", () => {
  it("min/max are true extremes, averages are sum/count (not averages of averages), empty buckets are null", () => {
    const from = Date.parse("2026-11-20T18:30:00Z"), to = from + 3 * DAY_MS;
    const pts = randomPoints(42, from / 1000, to / 1000, 90).filter((_, i) => i % 7 !== 0);
    // remove day 2 entirely: an empty bucket must stay null, never zero
    const kept = pts.filter((p) => p.t * 1000 < from + DAY_MS || p.t * 1000 >= from + 2 * DAY_MS);
    const hours = new Map<number, HourStats>();
    for (const p of kept) {
      const h = hourFloor(p.t * 1000);
      const x = hours.get(h) ?? { hourStart: h, n: 0, valid: 0, testMode: 0, lastMs: 0, mq6Min: null, mq6Max: null, mq6Sum: null, mq6N: 0,
        mq2Min: null, mq2Max: null, mq2Sum: null, mq2N: 0, tMin: null, tMax: null, tSum: null, tN: 0, hMin: null, hMax: null, hSum: null, hN: 0 } as HourStats;
      x.n++; x.lastMs = Math.max(x.lastMs, p.t * 1000);
      if (p.valid6 && p.mq6 !== null) { x.mq6N++; x.mq6Sum = (x.mq6Sum ?? 0) + p.mq6; x.mq6Min = Math.min(x.mq6Min ?? Infinity, p.mq6); x.mq6Max = Math.max(x.mq6Max ?? -Infinity, p.mq6); }
      if (p.temp !== null) { x.tN++; x.tSum = (x.tSum ?? 0) + Math.round(p.temp * 100); x.tMin = Math.min(x.tMin ?? Infinity, p.temp); x.tMax = Math.max(x.tMax ?? -Infinity, p.temp); }
      hours.set(h, x);
    }
    const { buckets, totals } = bucketize([...hours.values()], from, to, DAY_MS);
    expect(buckets).toHaveLength(3);
    for (const [i, b] of buckets.entries()) {
      const inB = kept.filter((p) => p.t * 1000 >= from + i * DAY_MS && p.t * 1000 < from + (i + 1) * DAY_MS);
      const g = inB.filter((p) => p.valid6 && p.mq6 !== null).map((p) => p.mq6!);
      const tt = inB.filter((p) => p.temp !== null).map((p) => p.temp!);
      expect(b.n).toBe(inB.length);
      expect(b.mq6Max).toBe(g.length ? Math.max(...g) : null);
      expect(b.mq6Min).toBe(g.length ? Math.min(...g) : null);
      expect(b.mq6Avg).toBe(g.length ? Math.round((g.reduce((a, v) => a + v, 0) / g.length) * 10) / 10 : null);
      // exact oracle: integer centi-degrees
      expect(b.tAvg).toBe(tt.length ? Math.round((tt.reduce((a, v) => a + Math.round(v * 100), 0) / 100 / tt.length) * 10) / 10 : null);
    }
    expect(buckets[1]).toMatchObject({ n: 0, mq6Max: null, mq6Avg: null, tAvg: null });
    expect(totals.readings).toBe(kept.length);
    expect(totals.lastReadingAt).toBe(new Date(Math.max(...kept.map((p) => p.t * 1000))).toISOString());
  });
});
