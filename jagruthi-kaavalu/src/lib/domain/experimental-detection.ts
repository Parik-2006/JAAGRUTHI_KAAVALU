/* PROVISIONAL gas / smoke anomaly detector (experimental prototype mode).
 * TypeScript mirror of firmware/jk_live_usb/experimental_detector.h. The firmware is the authority on the
 * live board (it drives the red LED and buzzer); this copy replays recorded datasets
 * (scripts/validate-experimental.ts) and is unit-tested for parity with the C++ version.
 * It indicates an ANOMALY only: MQ-6 / MQ-2 readings cannot confirm LPG leakage or fire. Temperature is
 * supporting evidence and never triggers or clears the alarm on its own.
 * Kept modular: further detectors (LPG, cooking, ML) can implement `Detector` and be replayed the same way. */

export type ExpConfig = {
  id: string;
  mq6Trigger: number; mq2Trigger: number;
  mq6Clear: number; mq2Clear: number;
  tempSupportC: number;
  triggerCount: number; clearCount: number;
  warmupMs: number;
  requireBaseline: boolean;
  adcLowRail: number;
};

/** Thresholds chosen from the recorded datasets (docs/hardware/EXPERIMENTAL_DETECTION.md). Must equal the
 *  defaults in experimental_detector.h (checked by the parity test). */
export const DEFAULT_EXP_CONFIG: ExpConfig = {
  id: "exp-gas-smoke-v1",
  mq6Trigger: 700, mq2Trigger: 1800,
  mq6Clear: 650, mq2Clear: 1650,
  tempSupportC: 30,
  triggerCount: 3, clearCount: 4,
  warmupMs: 120_000,
  requireBaseline: false,
  adcLowRail: 5,
};

export type ExpSample = { mq6: number; mq2: number; uptimeMs: number; baselineReady: boolean; tempC: number | null };

export type ExpState = {
  ready: boolean; alarm: boolean; elevatedCount: number; clearStreak: number;
  tempSupport: boolean; triggeredNow: boolean; clearedNow: boolean;
};

export interface Detector<S> { step(x: ExpSample): S; reset(): void }

export const initialExpState = (): ExpState =>
  ({ ready: false, alarm: false, elevatedCount: 0, clearStreak: 0, tempSupport: false, triggeredNow: false, clearedNow: false });

export class ExperimentalDetector implements Detector<ExpState> {
  s: ExpState = initialExpState();
  constructor(readonly cfg: ExpConfig = DEFAULT_EXP_CONFIG) {}
  reset() { this.s = initialExpState(); }

  step(x: ExpSample): ExpState {
    const c = this.cfg, s = { ...this.s, triggeredNow: false, clearedNow: false };
    s.tempSupport = x.tempC !== null && x.tempC >= c.tempSupportC;
    const valid = x.mq6 > c.adcLowRail && x.mq2 > c.adcLowRail && x.uptimeMs >= c.warmupMs && (!c.requireBaseline || x.baselineReady);
    s.ready = valid;
    if (!valid) { s.elevatedCount = 0; s.clearStreak = 0; return (this.s = s); }
    if (x.mq6 >= c.mq6Trigger || x.mq2 >= c.mq2Trigger) {
      s.clearStreak = 0;
      if (s.elevatedCount < c.triggerCount) s.elevatedCount++;
      if (s.elevatedCount >= c.triggerCount && !s.alarm) { s.alarm = true; s.triggeredNow = true; }
      return (this.s = s);
    }
    s.elevatedCount = 0;
    if (s.alarm) {
      if (x.mq6 < c.mq6Clear && x.mq2 < c.mq2Clear) {
        if (++s.clearStreak >= c.clearCount) { s.alarm = false; s.clearStreak = 0; s.clearedNow = true; }
      } else s.clearStreak = 0;
    }
    return (this.s = s);
  }
}

// ---------------------------------------------------------------- dataset replay

export type DatasetRow = {
  uptimeMs: number | null; mq6: number; mq2: number; tempC: number | null; humidity: number | null;
  ir: boolean | null; calibration: string; label: string;
};

/** Parses one recorded CSV (header row; columns as exported by the bench logger). Read-only: never writes. */
export function parseDatasetCsv(text: string): DatasetRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = lines.shift()!.split(",").map((h) => h.trim());
  const col = (n: string) => head.indexOf(n);
  const num = (v: string | undefined) => (v === undefined || v.trim() === "" ? null : Number(v));
  return lines.map((l) => {
    const c = l.split(",");
    return {
      uptimeMs: num(c[col("sample_uptime_ms")]),
      mq6: Number(c[col("mq6_adc")]), mq2: Number(c[col("mq2_adc")]),
      tempC: num(c[col("temperature_c")]), humidity: num(c[col("humidity_pct")]),
      ir: col("ir_object") >= 0 ? c[col("ir_object")]?.trim() === "true" : null,
      calibration: c[col("calibration_state")]?.trim() ?? "", label: c[col("environment_label")]?.trim() ?? "",
    };
  });
}

export type ReplayResult = { alarms: boolean[]; incidents: { start: number; end: number | null }[]; readySamples: number; tempSupportSamples: number };

/** Replays rows through a fresh detector. A missing uptime (one recording has none) is treated as a sample
 *  taken after the warm-up, which is when that recording was made. */
export function replay(rows: DatasetRow[], cfg: ExpConfig = DEFAULT_EXP_CONFIG, det = new ExperimentalDetector(cfg)): ReplayResult {
  const alarms: boolean[] = [];
  const incidents: ReplayResult["incidents"] = [];
  let ready = 0, temp = 0;
  rows.forEach((r, i) => {
    const s = det.step({ mq6: r.mq6, mq2: r.mq2, uptimeMs: r.uptimeMs ?? Number.MAX_SAFE_INTEGER,
      baselineReady: r.calibration === "calibrated", tempC: r.tempC });
    if (s.triggeredNow) incidents.push({ start: i, end: null });
    if (s.clearedNow) incidents[incidents.length - 1]!.end = i;
    if (s.ready) ready++;
    if (s.tempSupport) temp++;
    alarms.push(s.alarm);
  });
  return { alarms, incidents, readySamples: ready, tempSupportSamples: temp };
}

export type SeriesStats = { min: number; max: number; mean: number; sd: number; maxStep: number };
export function seriesStats(x: number[]): SeriesStats {
  const n = x.length, mean = x.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(x.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  let maxStep = 0;
  for (let i = 1; i < n; i++) maxStep = Math.max(maxStep, Math.abs(x[i]! - x[i - 1]!));
  return { min: Math.min(...x), max: Math.max(...x), mean, sd, maxStep };
}

/** Lengths of runs of consecutive true values. */
export function runLengths(flags: boolean[]): number[] {
  const out: number[] = [];
  let r = 0;
  for (const f of [...flags, false]) { if (f) r++; else if (r) { out.push(r); r = 0; } }
  return out;
}

/** An alert raised by the experimental anomaly rule alone (not the calibrated relative rule). Such an alert
 *  is labelled "Possible gas / smoke hazard — experimental detection" and never as a confirmed leak or fire. */
export function isExperimentalOnly(details: unknown): boolean {
  const d = (details as { detection?: unknown } | null)?.detection;
  return Array.isArray(d) && (d.includes("experimental") || d.includes("experimental_self_test")) && !d.includes("relative");
}
