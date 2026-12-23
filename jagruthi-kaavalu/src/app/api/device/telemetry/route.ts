import { route } from "@/lib/server/api";
import { telemetrySchema } from "@/lib/schemas/device";
import { authenticateDevice, ingestTelemetry } from "@/lib/server/services/devices";
import { asService } from "@/lib/server/db";
import { fetchCommands, type CommandRow } from "@/lib/server/services/commands";
import { databaseTenancy } from "@/lib/server/tenancy/household";
import { deviceCommandTx } from "@/lib/server/tenancy/devices";

/** ESP32 batch upload. Response piggybacks pending commands so the device needs one request per cycle. */
export const POST = route(telemetrySchema, async (t, { req }) => {
  const device = await authenticateDevice(req);
  const result = await ingestTelemetry(device, t);
  // Phase 4.5: in database mode the commands come from the household database of the CURRENT assignment
  const commands = databaseTenancy()
    ? await deviceCommandTx<CommandRow[]>(device, async (tx) => [...await fetchCommands(tx, device.id, false)], [])
    : device.householdId ? await asService((tx) => fetchCommands(tx, device.id, false)) : [];
  const paired = databaseTenancy() ? !("unassigned" in result) : !!device.householdId;
  return { ...result, paired, commands: commands.map((c) => ({ id: c.id, type: "SHUT_OFF", nonce: c.nonce, expires_at: c.expires_at })) };
});
