/** How the gas-supply (valve) state may honestly be presented. Pure, unit-tested.
 *
 * Rules:
 * - A value is only shown as "reported" if the device has actually communicated. Database
 *   defaults (e.g. the 'open' written when a virtual device is created) are never presented as
 *   a report: with no communication the state is "no_report".
 * - A report from a device that has gone quiet is "stale": shown as last-reported, may be out of date.
 * - Simulated valves are always labelled as simulated.
 * - There is no valve position sensor, so nothing is ever presented as physically confirmed.
 *   Command acknowledgement is handled separately (lib/domain/status.ts: isolation_unverified).
 */
export type ValveView =
  | { kind: "no_device" }
  | { kind: "no_report" }
  | { kind: "not_installed" }
  | { kind: "reported" | "stale"; value: "open" | "closed" | "unknown"; simulated: boolean };

export type ValveInput = null | {
  kind: "physical" | "virtual";
  lastSeenAt: string | null;
  online: boolean;
  valveReported: string | null;
  valveMode: string | null;
  valveValidated: boolean;
};

export function deriveValveView(d: ValveInput): ValveView {
  if (!d) return { kind: "no_device" };
  const simulated = d.kind === "virtual" || d.valveMode === "simulated";
  if (d.kind === "physical" && !d.valveValidated && !simulated) return { kind: "not_installed" };
  if (!d.lastSeenAt) return { kind: "no_report" };
  const value = d.valveReported === "open" || d.valveReported === "closed" ? d.valveReported : "unknown";
  if (value === "unknown") return { kind: d.online ? "reported" : "stale", value, simulated };
  return { kind: d.online ? "reported" : "stale", value, simulated };
}
