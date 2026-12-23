/** Derived signal features used by the sensor-analysis page. Mirrors ml/features.py. */
export type Sample = { at: string; mq6: number | null; mq2: number | null; t: number | null; h: number | null; mq6Baseline: number | null; mq2Baseline: number | null };

export function rolling(values: (number | null)[], window: number, fn: (xs: number[]) => number): (number | null)[] {
  return values.map((_, i) => {
    const xs = values.slice(Math.max(0, i - window + 1), i + 1).filter((v): v is number => v !== null);
    return xs.length >= Math.min(window, 2) ? fn(xs) : null;
  });
}
export const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const std = (xs: number[]) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
const r1 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

export function deriveFeatures(samples: Sample[], window = 8) {
  const mq6 = samples.map((s) => s.mq6), mq2 = samples.map((s) => s.mq2);
  const ma6 = rolling(mq6, window, mean), ma2 = rolling(mq2, window, mean);
  const sd6 = rolling(mq6, window, std), sd2 = rolling(mq2, window, std);
  return samples.map((s, i) => {
    const prev = samples[i - 1];
    return {
      at: s.at,
      mq6Dev: s.mq6 !== null && s.mq6Baseline ? r1(((s.mq6 - s.mq6Baseline) / s.mq6Baseline) * 100) : null,
      mq2Dev: s.mq2 !== null && s.mq2Baseline ? r1(((s.mq2 - s.mq2Baseline) / s.mq2Baseline) * 100) : null,
      mq6Ma: r1(ma6[i] ?? null), mq2Ma: r1(ma2[i] ?? null),
      mq6Sd: r1(sd6[i] ?? null), mq2Sd: r1(sd2[i] ?? null),
      mq6Roc: prev && s.mq6 !== null && prev.mq6 !== null ? s.mq6 - prev.mq6 : null,
      mq2Roc: prev && s.mq2 !== null && prev.mq2 !== null ? s.mq2 - prev.mq2 : null,
    };
  });
}

/** Least-squares slope of the baseline in ADC counts per day; a simple drift indicator. */
export function driftPerDay(points: { at: string; v: number }[]): number | null {
  if (points.length < 2) return null;
  const xs = points.map((p) => new Date(p.at).getTime() / 86_400_000), ys = points.map((p) => p.v);
  const mx = mean(xs), my = mean(ys);
  const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  if (den === 0) return null;
  return r1(xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / den);
}
