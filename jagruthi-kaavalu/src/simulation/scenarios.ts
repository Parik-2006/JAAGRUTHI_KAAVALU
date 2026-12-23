/**
 * The 25 reproducible simulation scenarios. Each scenario is a pure function of
 * (step, seeded rng). Values are synthetic ADC counts built around the recorded reference
 * baselines (MQ-6 239, MQ-2 775, 27.1 °C, 44.6 %RH). They test software behaviour only and
 * are never genuine gas measurements.
 */
import { REFERENCE, ADC_MAX } from "@/lib/domain/detection";
import { noise } from "@/lib/domain/rng";

export type ScriptAction =
  | "user_ack" | "user_shutoff" | "multi_user_shutoff" | "duplicate_shutoff"
  | "notification_denied" | "notification_failed" | "expire_command";

export type Frame = {
  mq6: number | null;
  mq2: number | null;
  temperature: number | null;
  humidity: number | null;
  ir: boolean;
  deviceOnline: boolean;   // ESP32 powered and running
  networkUp: boolean;      // Wi-Fi / internet path
  backendUp: boolean;      // API reachable
  powerOk: boolean;
  actions?: ScriptAction[];
};

export type ScenarioBehaviour = {
  valveFails?: boolean;
  ackDelaySteps?: number;
  warmupSteps?: number;
};

export type Scenario = {
  id: number;
  key: string;
  steps: number;
  behaviour?: ScenarioBehaviour;
  frame: (step: number, rng: () => number) => Frame;
};

const clampAdc = (v: number) => Math.max(0, Math.min(ADC_MAX, Math.round(v)));

function ambient(rng: () => number): Frame {
  return {
    mq6: clampAdc(REFERENCE.mq6Baseline + noise(rng, 5)),
    mq2: clampAdc(REFERENCE.mq2Baseline + noise(rng, 9)),
    temperature: Math.round((REFERENCE.temperature + noise(rng, 0.15)) * 10) / 10,
    humidity: Math.round((REFERENCE.humidity + noise(rng, 0.4)) * 10) / 10,
    ir: false, deviceOnline: true, networkUp: true, backendUp: true, powerOk: true,
  };
}

/** Smooth ramp from 0 to 1 between steps a and b. */
const ramp = (s: number, a: number, b: number) => Math.max(0, Math.min(1, (s - a) / (b - a)));

/** Elevated reading shape used by leak-like scenarios (rise, plateau). */
function leakLike(rng: () => number, s: number, opts: { mq6?: number; mq2?: number; start?: number; rise?: number }) {
  const f = ambient(rng);
  const k = ramp(s, opts.start ?? 6, (opts.start ?? 6) + (opts.rise ?? 12));
  if (opts.mq6) f.mq6 = clampAdc(f.mq6! + opts.mq6 * k);
  if (opts.mq2) f.mq2 = clampAdc(f.mq2! + opts.mq2 * k);
  return f;
}

const at = (s: number, step: number, a: ScriptAction): ScriptAction[] | undefined => (s === step ? [a] : undefined);

export const SCENARIOS: Scenario[] = [
  { id: 1, key: "normal_ambient", steps: 60, frame: (_s, r) => ambient(r) },
  { id: 2, key: "gradual_mq6", steps: 60, frame: (s, r) => leakLike(r, s, { mq6: 260, rise: 24 }) },
  { id: 3, key: "gradual_mq2", steps: 60, frame: (s, r) => leakLike(r, s, { mq2: 420, rise: 24 }) },
  { id: 4, key: "both_increase", steps: 60, frame: (s, r) => leakLike(r, s, { mq6: 220, mq2: 380, rise: 16 }) },
  {
    id: 5, key: "short_spike", steps: 40,
    frame: (s, r) => { const f = ambient(r); if (s === 10 || s === 11) f.mq6 = 520; return f; }, // 2 samples: below the 3-sample rule
  },
  { id: 6, key: "persistent_abnormal", steps: 80, frame: (s, r) => leakLike(r, s, { mq6: 300, mq2: 400, start: 4, rise: 4 }) },
  { id: 7, key: "stuck_sensor", steps: 40, frame: (s, r) => { const f = ambient(r); if (s >= 8) f.mq2 = 781; return f; } },
  { id: 8, key: "sensor_disconnected", steps: 40, frame: (s, r) => { const f = ambient(r); if (s >= 8) f.mq6 = 0; return f; } },
  { id: 9, key: "adc_saturation", steps: 40, frame: (s, r) => { const f = ambient(r); if (s >= 8) f.mq2 = ADC_MAX; return f; } },
  {
    id: 10, key: "dht22_failure", steps: 40,
    frame: (s, r) => { const f = ambient(r); if (s >= 8 && s % 3 !== 0) { f.temperature = null; f.humidity = null; } return f; },
  },
  { id: 11, key: "ir_object", steps: 40, frame: (s, r) => ({ ...ambient(r), ir: s >= 6 && s < 30 }) },
  { id: 12, key: "esp32_disconnected", steps: 50, frame: (s, r) => ({ ...ambient(r), deviceOnline: !(s >= 10 && s < 40) }) },
  {
    id: 13, key: "network_failure", steps: 60,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 14, rise: 6 }), networkUp: !(s >= 10 && s < 40) }),
  },
  {
    id: 14, key: "backend_unavailable", steps: 60,
    frame: (s, r) => ({ ...leakLike(r, s, { mq2: 400, start: 14, rise: 6 }), backendUp: !(s >= 10 && s < 40) }),
  },
  {
    id: 15, key: "notification_denied", steps: 40,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 2, "notification_denied") }),
  },
  {
    id: 16, key: "notification_failed", steps: 40,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 2, "notification_failed") }),
  },
  {
    id: 17, key: "user_acknowledges", steps: 50,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 16, "user_ack") }),
  },
  { id: 18, key: "user_ignores", steps: 60, frame: (s, r) => leakLike(r, s, { mq6: 260, start: 4, rise: 4 }) }, // local countdown isolates
  {
    id: 19, key: "multiple_users_shutoff", steps: 50,
    frame: (s, r) => ({ ...leakLike(r, s, { mq2: 400, start: 4, rise: 4 }), actions: at(s, 14, "multi_user_shutoff") }),
  },
  {
    id: 20, key: "simulated_valve_closure", steps: 50,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 14, "user_shutoff") }),
  },
  {
    id: 21, key: "simulated_valve_failure", steps: 50, behaviour: { valveFails: true },
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 14, "user_shutoff") }),
  },
  {
    id: 22, key: "power_failure", steps: 50,
    frame: (s, r) => { const off = s >= 15 && s < 35; return { ...ambient(r), deviceOnline: !off, powerOk: !off }; },
  },
  {
    id: 23, key: "delayed_acknowledgement", steps: 60, behaviour: { ackDelaySteps: 10 },
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 14, "user_shutoff") }),
  },
  {
    id: 24, key: "duplicate_command", steps: 50,
    frame: (s, r) => ({ ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), actions: at(s, 14, "duplicate_shutoff") }),
  },
  {
    id: 25, key: "expired_command", steps: 60,
    frame: (s, r) => {
      const f = { ...leakLike(r, s, { mq6: 260, start: 4, rise: 4 }), networkUp: !(s >= 15 && s < 45) };
      f.actions = s === 14 ? ["user_shutoff"] : s === 16 ? ["expire_command"] : undefined;
      return f;
    },
  },
];

export const scenarioByKey = (key: string) => SCENARIOS.find((s) => s.key === key);
/** Scenarios offered to household users as guided practice (simple, non-technical). */
export const PRACTICE_SCENARIOS = ["normal_ambient", "user_acknowledges", "simulated_valve_closure", "esp32_disconnected"];
