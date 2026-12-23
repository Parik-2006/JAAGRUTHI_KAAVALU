/* Live hardware dashboard: pure rules shared by the API and the page (no I/O, unit-tested in
 * tests/unit/live-telemetry.test.ts).
 *
 * Everything here works on what the PHYSICAL device reported and the server stored. Nothing is
 * invented: an unreported value stays null and is shown as "not reported" / UNKNOWN. */

export type BlueMode = "off" | "on" | "blinking";

/** One stored reading of the physical device, as returned by GET /api/household/live. */
export type LiveReading = {
  id: number;
  sampledAt: string;           // ISO, device sample time (laptop clock via the bridge, or NTP)
  receivedAt: string;          // ISO, server receive time
  mq6: number | null; mq2: number | null;
  t: number | null; h: number | null;
  ir: boolean | null;
  mq6Baseline: number | null; mq2Baseline: number | null;
  mq6Threshold: number | null; mq2Threshold: number | null;
  red: boolean | null; green: boolean | null; blue: boolean | null; blueMode: BlueMode | null;
  buzzer: boolean | null;
  highCount: number | null; highRequired: number | null;
  baselineReady: boolean | null;
  status: string | null;
  mq6Valid: boolean; mq2Valid: boolean; dhtValid: boolean;
  firmware: string | null;
  simulated: boolean;          // data_source REAL_DURING_SOFTWARE_SIM (firmware "1" command)
  warmingUp: boolean;          // quality flag set by the server from the upload's warming_up
  // Provisional experimental anomaly detection (firmware 1.1.0+; null when not reported)
  expEnabled?: boolean | null; expReady?: boolean | null; expAlarm?: boolean | null;
  expCount?: number | null; expRequired?: number | null; expTempSupport?: boolean | null;
  expConfig?: ExpThresholds | null;
};

/** Experimental thresholds the firmware reports with each reading. */
export type ExpThresholds = { mq6: number; mq2: number; mq6_clear: number; mq2_clear: number; temp_c: number; warmup_s: number };

export type Connection = "connected" | "disconnected" | "never";

/** A device is live while its newest reading arrived within max(10 s, 4 sample intervals). Measured on
 *  the SERVER clock (receivedAt vs. serverNow), so a wrong laptop or phone clock cannot fake freshness. */
export function liveWindowMs(intervalMs: number | null | undefined) {
  return Math.max(10_000, 4 * (intervalMs && intervalMs > 0 ? intervalMs : 2500));
}
export function connectionState(latestReceivedAt: string | null | undefined, serverNow: number, intervalMs: number | null | undefined): Connection {
  if (!latestReceivedAt) return "never";
  const age = serverNow - Date.parse(latestReceivedAt);
  return age <= liveWindowMs(intervalMs) ? "connected" : "disconnected";
}

/** Gas monitoring is ready only when the firmware says so AND reports usable thresholds. Older firmware
 *  without `baselineReady` falls back to "not warming up and thresholds above zero". */
export function baselineReady(r: Pick<LiveReading, "baselineReady" | "warmingUp" | "mq6Threshold" | "mq2Threshold"> | null | undefined) {
  if (!r) return false;
  const thresholdsOk = (r.mq6Threshold ?? 0) > 0 && (r.mq2Threshold ?? 0) > 0;
  return (r.baselineReady ?? !r.warmingUp) && thresholdsOk;
}

export type DeviceState = "connected" | "initializing" | "disconnected" | "never";
export function deviceState(conn: Connection, latest: LiveReading | null): DeviceState {
  if (conn !== "connected") return conn;
  return baselineReady(latest) ? "connected" : "initializing";
}

/** What an LED indicator shows. Disconnected => the last reported value is not current: UNKNOWN. */
export type LedView = "on" | "off" | "blinking" | "unknown";
export function ledView(value: boolean | null | undefined, conn: Connection, mode?: BlueMode | null): LedView {
  if (conn !== "connected") return "unknown";
  if (mode) return mode;
  if (value === null || value === undefined) return "unknown";
  return value ? "on" : "off";
}

// ---------------------------------------------------------------- classification

export type GasClass = "alarm" | "experimental_alarm" | "simulated_alarm" | "elevated" | "normal" | "not_ready" | "unavailable";
export type CookingClass = "suppressed_by_gas" | "possible" | "presence_only" | "none" | "unavailable";
export type Classification = {
  /** Possible LPG / combustible gas hazard: from the firmware's own alarm and thresholds. */
  gas: GasClass;
  /** Flame / fire: no flame sensor is fitted. The IR module is an object (proximity) sensor. */
  fire: "unavailable";
  /** Possible cooking activity: EXPERIMENTAL. Never reported while gas is elevated or alarming. */
  cooking: CookingClass;
  cookingEvidence: { irSamples: number; tempRise: number | null };
};

/** Minimum share of recent samples with an object detected near the sensor for "possible cooking". */
const COOKING_IR_SHARE = 0.6;
/** Temperature rise (°C) over the recent window that, with presence, suggests a stove in use. */
const COOKING_TEMP_RISE = 1.5;

/** `recent` = the readings of roughly the last 5 minutes, oldest first, including `latest`. */
export function classify(latest: LiveReading | null, recent: LiveReading[], conn: Connection): Classification {
  const evidence = { irSamples: 0, tempRise: null as number | null };
  if (!latest || conn !== "connected") return { gas: "unavailable", fire: "unavailable", cooking: "unavailable", cookingEvidence: evidence };

  // Gas first: the firmware's alarm (red LED / buzzer) is authoritative and highest priority. A real rule
  // outranks the experimental one, and both outrank the "1" software simulation.
  const relativeAlarm = latest.status === "GAS_SENSOR_WARNING";
  const selfTest = latest.status === "EXPERIMENTAL_SELF_TEST";
  const experimentalAlarm = !selfTest && (latest.status === "EXPERIMENTAL_ANOMALY" || (latest.expAlarm === true && !latest.simulated));
  const simulation = selfTest || latest.status === "SIMULATED_GAS_LEAKAGE" || (latest.red === true && latest.simulated);
  let gas: GasClass;
  if (relativeAlarm) gas = "alarm";
  else if (experimentalAlarm) gas = "experimental_alarm";
  else if (simulation) gas = "simulated_alarm";
  else if (latest.red === true) gas = "alarm";                       // older firmware: red LED without a status
  else if ((latest.expEnabled && (latest.expCount ?? 0) > 0)) gas = "elevated";
  else if (!baselineReady(latest)) gas = "not_ready";
  else {
    const over = (v: number | null, th: number | null) => v !== null && th !== null && th > 0 && v >= th;
    gas = (latest.highCount ?? 0) > 0 || over(latest.mq6, latest.mq6Threshold) || over(latest.mq2, latest.mq2Threshold) ? "elevated" : "normal";
  }

  const window = recent.filter((r) => r.ir !== null);
  evidence.irSamples = window.filter((r) => r.ir === true).length;
  const temps = recent.filter((r) => r.dhtValid && r.t !== null).map((r) => r.t as number);
  evidence.tempRise = temps.length >= 4 ? Math.round((temps[temps.length - 1]! - Math.min(...temps)) * 10) / 10 : null;

  let cooking: CookingClass;
  // Never call an active or building gas condition "cooking", and never classify without valid gas monitoring.
  if (gas === "alarm" || gas === "experimental_alarm" || gas === "simulated_alarm" || gas === "elevated") cooking = "suppressed_by_gas";
  else if (gas === "not_ready" || window.length < 4) cooking = "unavailable";
  else {
    const presence = evidence.irSamples / window.length >= COOKING_IR_SHARE;
    const warming = evidence.tempRise !== null && evidence.tempRise >= COOKING_TEMP_RISE;
    cooking = presence && warming ? "possible" : presence ? "presence_only" : "none";
  }
  return { gas, fire: "unavailable", cooking, cookingEvidence: evidence };
}

// ---------------------------------------------------------------- charts

export type ChartPoint = { x: number; mq6: number | null; mq2: number | null; t: number | null; h: number | null };

/** Points for a rolling window ending at `now`: only stored samples, and a null point inserted wherever
 *  two consecutive samples are further apart than 3 sample intervals (so the line breaks at gaps instead
 *  of drawing a straight segment across missing data). Also breaks between the last sample and `now`
 *  when the device has gone silent. */
export function chartPoints(readings: LiveReading[], now: number, windowMs: number, intervalMs: number | null | undefined): ChartPoint[] {
  const gap = 3 * (intervalMs && intervalMs > 0 ? intervalMs : 2500);
  const from = now - windowMs;
  const pts: ChartPoint[] = [];
  let prev: number | null = null;
  for (const r of readings) {
    const x = Date.parse(r.sampledAt);
    if (!(x >= from) || x > now + gap) continue;
    if (prev !== null && x - prev > gap) pts.push({ x: prev + 1, mq6: null, mq2: null, t: null, h: null });
    pts.push({
      x,
      mq6: r.mq6Valid ? r.mq6 : null, mq2: r.mq2Valid ? r.mq2 : null,
      t: r.dhtValid ? r.t : null, h: r.dhtValid ? r.h : null,
    });
    prev = x;
  }
  if (prev !== null && now - prev > gap) pts.push({ x: prev + 1, mq6: null, mq2: null, t: null, h: null });
  return pts;
}

/** Merges a new page of readings into the client buffer: de-duplicates by id, keeps id order, and drops
 *  everything older than `keepMs` before `now` (bounded memory: at 2.5 s per sample, 15 min ≈ 360 rows). */
export function mergeReadings(buffer: LiveReading[], incoming: LiveReading[], now: number, keepMs: number, max = 1200): LiveReading[] {
  if (!incoming.length && buffer.length && Date.parse(buffer[0]!.sampledAt) >= now - keepMs) return buffer;
  const byId = new Map<number, LiveReading>();
  for (const r of buffer) byId.set(r.id, r);
  for (const r of incoming) byId.set(r.id, r);
  const from = now - keepMs;
  const out = [...byId.values()].filter((r) => Date.parse(r.sampledAt) >= from).sort((a, b) => Date.parse(a.sampledAt) - Date.parse(b.sampledAt) || a.id - b.id);
  return out.length > max ? out.slice(out.length - max) : out;
}
