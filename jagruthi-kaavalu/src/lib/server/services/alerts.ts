import "server-only";
import type { Tx } from "../db";

export type AlertType = "POSSIBLE_LEAK" | "SENSOR_FAULT" | "DEVICE_OFFLINE" | "DHT_FAILURE" | "POWER_FAILURE";
const SEVERITY: Record<AlertType, "info" | "warning" | "critical"> = {
  POSSIBLE_LEAK: "critical", SENSOR_FAULT: "warning", DEVICE_OFFLINE: "warning", DHT_FAILURE: "info", POWER_FAILURE: "warning",
};

/** Opens an alert unless one of the same type is already active for the device. Returns the new id or null. */
export async function openAlert(tx: Tx, d: { deviceId: string; householdId: string | null; isSimulation: boolean },
                                type: AlertType, details: Record<string, unknown> = {}) {
  const [row] = await tx`
    insert into public.alert_events (household_id, device_id, type, severity, is_simulation, details)
    values (${d.householdId}, ${d.deviceId}, ${type}, ${SEVERITY[type]}, ${d.isSimulation}, ${tx.json(details as never)})
    on conflict (device_id, type) where status = 'active' do nothing
    returning id`;
  return (row?.id as string | undefined) ?? null;
}

export async function resolveAlert(tx: Tx, deviceId: string, type: AlertType) {
  await tx`update public.alert_events set status = 'resolved', resolved_at = now()
    where device_id = ${deviceId} and type = ${type} and status = 'active'`;
}
