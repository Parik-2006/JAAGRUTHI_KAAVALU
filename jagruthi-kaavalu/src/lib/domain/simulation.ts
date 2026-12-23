/**
 * Virtual ESP32. Runs the same experimental detection used by the firmware against
 * scenario frames and models local behaviour that must not depend on the cloud:
 * detection, the simulation-only 60 s local isolation countdown, buffering during outages,
 * and the normally-closed valve closing on power loss. Pure and deterministic.
 */
import { initialDetector, step as detect, type DetectorState, REFERENCE } from "./detection";
import { type Frame } from "@/simulation/scenarios";

export const SAMPLE_INTERVAL_MS = 2500;
export const LOCAL_COUNTDOWN_STEPS = 24; // 24 x 2.5 s = 60 s. Simulation-only (see SECURITY_AND_SAFETY.md)
export const MAX_BUFFER = 240;          // 10 min of samples kept on-device during an outage

export type LocalReading = {
  step: number;
  mq6: number | null; mq2: number | null;
  temperature: number | null; humidity: number | null; ir: boolean;
  mq6Valid: boolean; mq2Valid: boolean; dhtValid: boolean;
  warning: boolean; raisedNow: boolean; clearedNow: boolean; fault: boolean;
};

export type SimEvent = { kind: string; message: string };

export type SimState = {
  detector: DetectorState;
  valve: "open" | "closed";
  valveClosedBy: null | "local_countdown" | "command" | "power_loss";
  countdown: number | null;
  buffered: LocalReading[];
  online: boolean;
  linkUp: boolean;
  warmupLeft: number;
  faultActive: boolean;
  dhtFaultActive: boolean;
  irActive: boolean;
};

export function initialSimState(warmupSteps = 0): SimState {
  return {
    detector: initialDetector(REFERENCE.mq6Baseline, REFERENCE.mq2Baseline),
    valve: "open", valveClosedBy: null, countdown: null, buffered: [],
    online: true, linkUp: true, warmupLeft: warmupSteps, faultActive: false, dhtFaultActive: false, irActive: false,
  };
}

export type AdvanceResult = { state: SimState; local: LocalReading | null; upload: LocalReading[]; events: SimEvent[] };

export function advance(prev: SimState, frame: Frame, stepNo: number): AdvanceResult {
  const s: SimState = { ...prev, buffered: [...prev.buffered] };
  const events: SimEvent[] = [];
  const ev = (kind: string, message: string) => events.push({ kind, message });

  // ---- power and device availability
  if (!frame.powerOk && s.online) {
    ev("power_loss", "Power lost. Normally closed valve de-energises and is expected to close.");
    if (s.valve === "open") { s.valve = "closed"; s.valveClosedBy = "power_loss"; }
  }
  if (!frame.deviceOnline) {
    if (s.online) ev("device_offline", "ESP32 stopped reporting.");
    s.online = false;
    return { state: s, local: null, upload: [], events };
  }
  if (!s.online) {
    ev("device_online", "ESP32 is reporting again.");
    if (s.valveClosedBy === "power_loss") ev("valve_stays_closed", "Power restored. Valve stays closed until local, inspected restoration.");
    s.online = true;
    // reboot: detector restarts from stored baselines
    s.detector = initialDetector(s.detector.mq6.baseline, s.detector.mq2.baseline);
    s.countdown = null;
  }

  // ---- local detection (independent of network, backend, app and ML)
  const r = detect(s.detector, frame.mq6, frame.mq2);
  s.detector = r.state;
  const dhtValid = frame.temperature !== null && frame.humidity !== null;
  const warming = s.warmupLeft > 0;
  if (warming) s.warmupLeft -= 1;

  const local: LocalReading = {
    step: stepNo, mq6: frame.mq6, mq2: frame.mq2, temperature: frame.temperature, humidity: frame.humidity, ir: frame.ir,
    mq6Valid: r.mq6Validity === "ok" || r.mq6Validity === "saturated_high",
    mq2Valid: r.mq2Validity === "ok" || r.mq2Validity === "saturated_high",
    dhtValid, warning: r.warning, raisedNow: r.raisedNow, clearedNow: r.clearedNow, fault: r.fault,
  };

  if (r.raisedNow) {
    ev("warning_raised", "Experimental warning: a sensor stayed above its threshold for 3 consecutive samples.");
    if (s.valve === "open") { s.countdown = LOCAL_COUNTDOWN_STEPS; ev("countdown_started", "Local isolation countdown started (60 s, simulation only)."); }
  }
  if (r.warning && !r.raisedNow && s.countdown !== null && s.valve === "open") {
    s.countdown -= 1;
    if (s.countdown <= 0) {
      s.valve = "closed"; s.valveClosedBy = "local_countdown"; s.countdown = null;
      ev("local_isolation", "No shut-off received in 60 s. Virtual device isolated gas locally.");
    }
  }
  if (r.clearedNow) { ev("warning_cleared", "Readings back below thresholds. Valve is not reopened automatically."); s.countdown = null; }
  if (r.mq6Validity === "saturated_high" || r.mq2Validity === "saturated_high") {
    if (!s.faultActive) ev("adc_saturation", "ADC at upper rail. Treated as abnormal and flagged for inspection.");
  }
  if (r.fault && !s.faultActive) ev("sensor_fault", `Sensor fault (MQ-6: ${r.mq6Validity}, MQ-2: ${r.mq2Validity}).`);
  if (!r.fault && s.faultActive) ev("sensor_fault_cleared", "Sensor readings valid again.");
  s.faultActive = r.fault || r.mq6Validity === "saturated_high" || r.mq2Validity === "saturated_high";
  if (!dhtValid && !s.dhtFaultActive) ev("dht_failure", "DHT22 read failed. Temperature and humidity unavailable.");
  if (dhtValid && s.dhtFaultActive) ev("dht_recovered", "DHT22 reading again.");
  s.dhtFaultActive = !dhtValid;
  if (frame.ir && !s.irActive) ev("ir_detected", "IR: object in front of the sensor. Informational only; protection unchanged.");
  s.irActive = frame.ir;

  // ---- upload path
  const link = frame.networkUp && frame.backendUp;
  let upload: LocalReading[] = [];
  if (!link) {
    if (s.linkUp) ev(frame.networkUp ? "backend_down" : "network_down",
      frame.networkUp ? "Backend unreachable. Device keeps monitoring and buffers readings." : "Wi-Fi/internet down. Device keeps monitoring and buffers readings.");
    s.linkUp = false;
    s.buffered.push(local);
    if (s.buffered.length > MAX_BUFFER) s.buffered.shift();
  } else {
    if (!s.linkUp) { ev("link_restored", `Connection restored. Uploading ${s.buffered.length} buffered readings.`); s.linkUp = true; }
    upload = [...s.buffered, local];
    s.buffered = [];
  }
  return { state: s, local, upload, events };
}
