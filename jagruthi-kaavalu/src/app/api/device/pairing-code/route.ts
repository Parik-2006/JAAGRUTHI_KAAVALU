import { route } from "@/lib/server/api";
import { authenticateDevice, issuePairingCode } from "@/lib/server/services/devices";
import { rateLimit } from "@/lib/server/ratelimit";

export const POST = route(undefined, async (_i, { req }) => {
  const device = await authenticateDevice(req);
  await rateLimit(`paircode:${device.id}`, 6, 3600);
  return issuePairingCode(device);
});
