/**
 * Experimental warning logic, kept identical to firmware/jagruthi_kaavalu/detection.h.
 * Values are raw 12-bit ADC counts, NOT gas concentration. Thresholds are demonstration
 * parameters, not validated LPG safety limits.
 */
export const ADC_MAX = 4095;
export const BASELINE_SAMPLES = 20;
export const CONSECUTIVE_REQUIRED = 3;
export const STUCK_RUN = 12;          // identical consecutive readings before "stuck" is flagged
export const SATURATION_MARGIN = 5;   // within 5 counts of the rails counts as saturated/disconnected

export const REFERENCE = { mq6Baseline: 239, mq2Baseline: 775, temperature: 27.1, humidity: 44.6 } as const;

export function thresholdFor(baseline: number): number {
  return baseline + Math.max(100, Math.floor(baseline * 0.3));
}

export function baselineFrom(samples: number[]): number {
  if (samples.length === 0) throw new Error("no samples");
  return Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
}

export type AdcValidity = "ok" | "saturated_high" | "saturated_low" | "stuck";

export type SensorState = { baseline: number; threshold: number; consecutive: number; lastValue: number | null; sameRun: number };
export type DetectorState = { mq6: SensorState; mq2: SensorState; warning: boolean };

export function initialDetector(mq6Baseline: number = REFERENCE.mq6Baseline, mq2Baseline: number = REFERENCE.mq2Baseline): DetectorState {
  const s = (b: number): SensorState => ({ baseline: b, threshold: thresholdFor(b), consecutive: 0, lastValue: null, sameRun: 0 });
  return { mq6: s(mq6Baseline), mq2: s(mq2Baseline), warning: false };
}

export function classifyAdc(value: number | null | undefined, sameRun: number): AdcValidity | "missing" {
  if (value === null || value === undefined || Number.isNaN(value)) return "missing";
  if (value >= ADC_MAX - SATURATION_MARGIN) return "saturated_high";
  if (value <= SATURATION_MARGIN) return "saturated_low";
  if (sameRun >= STUCK_RUN) return "stuck";
  return "ok";
}

function stepSensor(s: SensorState, value: number | null): { next: SensorState; validity: AdcValidity | "missing"; abnormal: boolean } {
  const sameRun = value !== null && value === s.lastValue ? s.sameRun + 1 : 0;
  const validity = classifyAdc(value, sameRun);
  // Invalid readings never count toward or against a warning: they raise a fault instead.
  // Saturated-high is treated as abnormal as well, because a real leak can rail the ADC.
  const abnormal = validity === "saturated_high" || (validity === "ok" && value! > s.threshold);
  const consecutive = abnormal ? s.consecutive + 1 : validity === "ok" ? 0 : s.consecutive;
  return { next: { ...s, consecutive, lastValue: value, sameRun }, validity, abnormal };
}

export type StepResult = {
  state: DetectorState;
  warning: boolean;
  raisedNow: boolean;
  clearedNow: boolean;
  mq6Validity: AdcValidity | "missing";
  mq2Validity: AdcValidity | "missing";
  fault: boolean;
};

/** One 2.5 s sample. A warning latches while either sensor stays above threshold and clears
 *  only after both are back to valid normal readings. Clearing never reopens a valve. */
export function step(state: DetectorState, mq6: number | null, mq2: number | null): StepResult {
  const a = stepSensor(state.mq6, mq6);
  const b = stepSensor(state.mq2, mq2);
  const trigger = a.next.consecutive >= CONSECUTIVE_REQUIRED || b.next.consecutive >= CONSECUTIVE_REQUIRED;
  const bothNormal = a.validity === "ok" && !a.abnormal && b.validity === "ok" && !b.abnormal;
  const warning = state.warning ? !bothNormal : trigger;
  const fault = (a.validity !== "ok" && a.validity !== "saturated_high") || (b.validity !== "ok" && b.validity !== "saturated_high");
  return {
    state: { mq6: a.next, mq2: b.next, warning },
    warning, raisedNow: warning && !state.warning, clearedNow: !warning && state.warning,
    mq6Validity: a.validity, mq2Validity: b.validity, fault,
  };
}
