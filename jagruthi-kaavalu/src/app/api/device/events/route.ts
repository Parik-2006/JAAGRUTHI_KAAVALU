import { route } from "@/lib/server/api";
import { deviceEventSchema } from "@/lib/schemas/device";
import { authenticateDevice, reconcileState } from "@/lib/server/services/devices";
import { asService } from "@/lib/server/db";
import { notifyAlert } from "@/lib/server/services/notifications";
import { databaseTenancy } from "@/lib/server/tenancy/household";
import { deviceEventTenant } from "@/lib/server/tenancy/devices";

/** Immediate event path for warnings, faults and local actions. Never blocks local protection:
 *  the device fires this and carries on whether or not it succeeds. */
export const POST = route(deviceEventSchema, async (e, { req }) => {
  const device = await authenticateDevice(req);
  if (databaseTenancy()) return deviceEventTenant(device, e);
  const opened = await asService(async (tx) => {
    await tx`update public.devices set last_seen_at = now() where id = ${device.id}`;
    await tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
      values (${device.id}, 'device', ${device.householdId}, ${"device." + e.event}, 'device', ${device.id},
              ${tx.json({ boot_id: e.boot_id, software_simulation: e.software_simulation, ...(e.detail ?? {}) })})`;
    const s = { warning: null as boolean | null, softwareSimulation: e.software_simulation, sensorsOk: null as boolean | null, dhtOk: null as boolean | null };
    if (e.event === "warning_raised") s.warning = true;
    if (e.event === "warning_cleared") s.warning = false;
    if (e.event === "sensor_fault") s.sensorsOk = false;
    if (e.event === "sensor_ok") s.sensorsOk = true;
    if (e.event === "dht_failure") s.dhtOk = false;
    if (e.event === "dht_ok") s.dhtOk = true;
    if (e.event === "local_isolation" || e.event === "manual_shutoff")
      await tx`update public.device_status set valve_reported = 'closed', updated_at = now() where device_id = ${device.id}`;
    if (e.event === "manual_restore")
      await tx`update public.device_status set valve_reported = 'open', updated_at = now() where device_id = ${device.id}`;
    return reconcileState(tx, device, s);
  });
  for (const a of opened) if (device.householdId) await notifyAlert({ householdId: device.householdId, alertId: a.id, type: a.type, isSimulation: !!a.software, experimental: !!a.experimental });
  return { ok: true };
});
