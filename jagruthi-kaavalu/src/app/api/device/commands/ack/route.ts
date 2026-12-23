import { route } from "@/lib/server/api";
import { commandAckSchema } from "@/lib/schemas/device";
import { authenticateDevice } from "@/lib/server/services/devices";
import { asService } from "@/lib/server/db";
import { acknowledgeCommand } from "@/lib/server/services/commands";
import { databaseTenancy } from "@/lib/server/tenancy/household";
import { deviceCommandTx } from "@/lib/server/tenancy/devices";

export const POST = route(commandAckSchema, async (a, { req }) => {
  const device = await authenticateDevice(req);
  const ack = (tx: Parameters<typeof acknowledgeCommand>[0]) => acknowledgeCommand(tx, device.id, false, {
    commandId: a.command_id, nonce: a.nonce, result: a.result, relayState: a.relay_state, valveMode: a.valve_mode, reason: a.reason,
  });
  // database mode: an acknowledgement for a command outside the current assignment's household is unknown
  if (databaseTenancy()) return deviceCommandTx(device, ack, { accepted: false as const, reason: "unknown_command" });
  return asService(ack);
});
