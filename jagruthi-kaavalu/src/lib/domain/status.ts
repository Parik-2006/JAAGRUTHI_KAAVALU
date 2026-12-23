/** Derives the single household status shown on Home. Pure, unit-tested.
 *  Rule: never return a reassuring state for stale, missing or invalid data. */
export type HomeState =
  | "no_device" | "unavailable" | "offline" | "warming_up" | "sensor_fault"
  | "no_warning" | "possible_leak" | "shutoff_requested" | "shutoff_executed" | "isolation_unverified";

export type CommandLite = { status: string; isSimulation: boolean } | null;

export type StatusInput = {
  now: number;
  device: null | {
    kind: "physical" | "virtual";
    lastSeenAt: string | null;
    uploadIntervalMs: number;
    warmingUp: boolean;
    mq6Valid: boolean | null;
    mq2Valid: boolean | null;
    simulationRunning: boolean;
    /** Phase 5.1: time of the newest reading in which BOTH gas sensors were valid. Contact alone (a command
     *  poll, an event, a heartbeat) refreshes lastSeenAt but proves nothing about gas monitoring. */
    lastValidGasAt: string | null;
  };
  activeAlertTypes: string[];
  latestCommand: CommandLite;
  /** Valve state the device last reported. "open" after a local, inspected restoration. */
  valveReported: "open" | "closed" | "unknown" | null;
};

export const OPEN_COMMAND = ["REQUESTED", "AUTHORIZED", "QUEUED", "DELIVERED"];
export const DONE_COMMAND = ["EXECUTED", "ACKNOWLEDGED"];

export function staleAfterMs(uploadIntervalMs: number) {
  return Math.max(90_000, uploadIntervalMs * 3);
}

export function isStale(lastSeenAt: string | null, uploadIntervalMs: number, now: number) {
  if (!lastSeenAt) return true;
  return now - new Date(lastSeenAt).getTime() > staleAfterMs(uploadIntervalMs);
}

export function deriveHomeState(i: StatusInput): HomeState {
  if (!i.device) return "no_device";
  const leak = i.activeAlertTypes.includes("POSSIBLE_LEAK");
  const cmd = i.latestCommand;
  // An emergency stays on screen even if the device has since gone quiet.
  // Valve reported closed (by command, local countdown or power loss) or a completed command
  // with no later local restoration. There is no position sensor, so physical closure is never "verified".
  const shutDone = i.valveReported === "closed" || (!!cmd && DONE_COMMAND.includes(cmd.status) && i.valveReported !== "open");
  if (shutDone) return i.device.kind === "virtual" ? "shutoff_executed" : "isolation_unverified";
  if (cmd && OPEN_COMMAND.includes(cmd.status)) return "shutoff_requested";
  if (leak) return "possible_leak";
  if (i.device.kind === "virtual" && !i.device.simulationRunning) return "unavailable";
  if (isStale(i.device.lastSeenAt, i.device.uploadIntervalMs, i.now)) return "offline";
  if (i.activeAlertTypes.includes("SENSOR_FAULT") || i.device.mq6Valid === false || i.device.mq2Valid === false) return "sensor_fault";
  if (i.device.mq6Valid === null || i.device.mq2Valid === null) return "unavailable";
  if (i.device.warmingUp) return "warming_up";
  // Phase 5.1: "no warning" (Monitoring active) needs a recent valid gas reading, not only a connected device.
  // A physical device that still polls but sends no usable gas readings is "unavailable". (Virtual devices are
  // governed by whether a simulation is running, above.)
  if (i.device.kind === "physical" && isStale(i.device.lastValidGasAt, i.device.uploadIntervalMs, i.now)) return "unavailable";
  return "no_warning";
}

export type Tone = "ok" | "warn" | "danger" | "info" | "muted";
export const TONE: Record<HomeState, Tone> = {
  no_device: "muted", unavailable: "muted", offline: "warn", warming_up: "info", sensor_fault: "warn",
  no_warning: "ok", possible_leak: "danger", shutoff_requested: "danger", shutoff_executed: "warn", isolation_unverified: "warn",
};
