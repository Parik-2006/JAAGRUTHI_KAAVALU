/** Phase 5 household status engine. Pure, deterministic, unit-tested (tests/unit/phase5-domain.test.ts).
 *
 * The server derives the device/incident state (lib/domain/status.ts deriveHomeState, unchanged). This
 * module combines it with what THIS phone knows about its own connection, and splits the result into
 * independent dimensions so that no single fact can hide another:
 *
 *   monitoring   what the device's evidence currently supports
 *   incident     recorded warnings, by severity and provenance
 *   application  whether this phone can refresh at all
 *   valve        what was last reported about the gas supply / shut-off request
 *   provenance   physical, device test, practice (virtual device) or demonstration household
 *
 * Precedence of the single headline ("hero") state, highest first (docs/architecture/HOUSEHOLD_STATUS_ENGINE.md):
 *   1. a recorded, unresolved, NON-practice possible leak       -> possible_leak (never hidden by anything)
 *   2. this phone cannot refresh (offline / server / household database / session) -> that application state
 *      (the last recorded state is no longer evidence of the present)
 *   3. a practice (virtual device) possible leak                -> possible_leak, provenance "practice"
 *   4. the server's state (shut-off states, offline, fault, unavailable, warming up, active)
 *   5. a running practice on a virtual device with no incident  -> practice
 * "Monitoring active" (no_warning) is only ever shown with fresh data from a reachable server.
 */
import type { HomeState } from "./status";
import { DONE_COMMAND, OPEN_COMMAND } from "./status";

export type AppConnection = "online" | "browser_offline" | "server_unavailable" | "tenant_unavailable" | "session_expired" | "access_revoked";
export type HeroState = HomeState | "practice" | Exclude<AppConnection, "online">;
export type MonitoringDim = "active" | "unavailable" | "warming_up" | "invalid_sensor" | "offline" | "not_configured" | "unknown_from_here";
export type IncidentDim = "none" | "advisory" | "warning" | "urgent";
export type Provenance = "physical" | "device_test" | "practice" | "demonstration";
export type ValveDim = "no_device" | "not_installed" | "no_report" | "open" | "closed" | "stale" | "requested" | "device_reported" | "failed" | "expired" | "unconfirmed";

export type ActiveIncident = { id: string; type: string; severity: string; isSimulation: boolean; software: boolean };

export type EvalInput = {
  now: number;
  server: null | {
    state: HomeState;
    isDemonstration: boolean;
    device: null | { kind: "physical" | "virtual"; online: boolean; lastSeenAt: string | null; valveReported: string | null; valveMode: string | null; valveValidated: boolean };
    activeIncidents: ActiveIncident[];
    command: null | { status: string; isSimulation: boolean };
    simulationRunning: boolean;
  };
  app: { connection: AppConnection; lastOkAt: number | null };
};

export type Evaluation = {
  hero: HeroState;
  monitoring: MonitoringDim;
  incident: IncidentDim;
  application: AppConnection;
  valve: ValveDim;
  provenance: Provenance;
  /** True when what is shown is older than the freshness limit for this phone's refresh. */
  dataStale: boolean;
  /** A genuine (non-practice) possible leak is recorded and unresolved. */
  genuineUrgent: boolean;
};

/** A successful refresh older than this is not current: polling is every 4 s with back-off up to 30 s. */
export const APP_FRESH_MS = 45_000;

export function classifyApiError(code: string | null, httpStatus: number | null): AppConnection {
  if (code === null && httpStatus === null) return "online";
  if (httpStatus === 401 || code === "NOT_AUTHENTICATED") return "session_expired";
  if (code === "NOT_IN_HOUSEHOLD" || code === "FORBIDDEN" || httpStatus === 403) return "access_revoked";
  if (code && /^TENAN(T|CY)_/.test(code)) return "tenant_unavailable";
  if (code === "NETWORK" || httpStatus === 0) return "server_unavailable";
  return "server_unavailable";
}

const MONITORING: Record<HomeState, MonitoringDim> = {
  no_device: "not_configured", unavailable: "unavailable", offline: "offline", warming_up: "warming_up", sensor_fault: "invalid_sensor",
  no_warning: "active", possible_leak: "active", shutoff_requested: "active", shutoff_executed: "active", isolation_unverified: "active",
};

export function commandValve(status: string | null | undefined): ValveDim | null {
  if (!status) return null;
  if (OPEN_COMMAND.includes(status)) return "requested";
  if (DONE_COMMAND.includes(status)) return "device_reported";
  if (status === "FAILED") return "failed";
  if (status === "EXPIRED") return "expired";
  if (status === "UNCONFIRMED") return "unconfirmed";
  return null;
}

export function evaluateHousehold(i: EvalInput): Evaluation {
  const s = i.server;
  const fresh = i.app.lastOkAt !== null && i.now - i.app.lastOkAt <= APP_FRESH_MS;
  const appProblem = i.app.connection !== "online" || !fresh;
  const application: AppConnection = i.app.connection !== "online" ? i.app.connection : fresh ? "online" : "server_unavailable";
  const incidents = s?.activeIncidents ?? [];
  const genuine = incidents.filter((a) => !a.isSimulation);
  const genuineUrgent = genuine.some((a) => a.type === "POSSIBLE_LEAK");
  const practiceUrgent = incidents.some((a) => a.isSimulation && a.type === "POSSIBLE_LEAK");
  const sevRank = (xs: ActiveIncident[]): IncidentDim =>
    xs.some((a) => a.severity === "critical") ? "urgent" : xs.some((a) => a.severity === "warning") ? "warning" : xs.length ? "advisory" : "none";
  // A genuine incident's severity is reported even while a practice runs; practice severity only if nothing genuine.
  const incident = genuine.length ? sevRank(genuine) : sevRank(incidents);

  let provenance: Provenance = "physical";
  if (s?.isDemonstration) provenance = "demonstration";
  else if (!genuineUrgent && (practiceUrgent || s?.device?.kind === "virtual" || s?.simulationRunning)) provenance = "practice";
  else if (genuine.some((a) => a.software)) provenance = "device_test";

  // valve: an outcome of the latest command first, otherwise the device's own last report
  let valve: ValveDim;
  const d = s?.device ?? null;
  const cmd = commandValve(s?.command?.status);
  if (!d) valve = "no_device";
  else if (cmd) valve = cmd;
  else if (d.kind === "physical" && !d.valveValidated && d.valveMode !== "simulated") valve = "not_installed";
  else if (!d.lastSeenAt) valve = "no_report";
  else if (!d.online) valve = "stale";
  else valve = d.valveReported === "closed" ? "closed" : d.valveReported === "open" ? "open" : "no_report";

  let hero: HeroState;
  let monitoring: MonitoringDim;
  if (!s) {
    hero = application === "online" ? "server_unavailable" : application;
    monitoring = "unknown_from_here";
  } else if (genuineUrgent) {
    hero = "possible_leak";
    monitoring = appProblem ? "unknown_from_here" : MONITORING[s.state];
  } else if (appProblem) {
    hero = application === "online" ? "server_unavailable" : application;
    monitoring = "unknown_from_here";
  } else if (practiceUrgent) {
    hero = "possible_leak";
    monitoring = MONITORING[s.state];
  } else if (s.simulationRunning && (s.state === "no_warning" || s.state === "warming_up")) {
    hero = "practice";
    monitoring = MONITORING[s.state];
  } else {
    hero = s.state;
    monitoring = MONITORING[s.state];
  }
  return { hero, monitoring, incident, application, valve, provenance, dataStale: !fresh, genuineUrgent };
}

export type HeroTone = "ok" | "warn" | "danger" | "info" | "muted";
export const HERO_TONE: Record<HeroState, HeroTone> = {
  no_device: "muted", unavailable: "muted", offline: "warn", warming_up: "info", sensor_fault: "warn",
  no_warning: "ok", possible_leak: "danger", shutoff_requested: "danger", shutoff_executed: "warn", isolation_unverified: "warn",
  practice: "info", browser_offline: "warn", server_unavailable: "warn", tenant_unavailable: "warn", session_expired: "muted", access_revoked: "muted",
};
