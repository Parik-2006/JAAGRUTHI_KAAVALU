import { route } from "@/lib/server/api";
import { authenticateDevice } from "@/lib/server/services/devices";
import { asService } from "@/lib/server/db";
import { fetchCommands, type CommandRow } from "@/lib/server/services/commands";
import { databaseTenancy } from "@/lib/server/tenancy/household";
import { deviceCommandTx } from "@/lib/server/tenancy/devices";

export const dynamic = "force-dynamic";
export const GET = route(undefined, async (_i, { req }) => {
  const device = await authenticateDevice(req);
  const cmds = databaseTenancy() ? await deviceCommandTx<CommandRow[]>(device, async (tx) => [...await fetchCommands(tx, device.id, false)], []) : await asService(async (tx) => {
    await tx`update public.devices set last_seen_at = now() where id = ${device.id}`;
    return fetchCommands(tx, device.id, false);
  });
  return { commands: cmds.map((c) => ({ id: c.id, type: "SHUT_OFF", nonce: c.nonce, expires_at: c.expires_at })) };
});
