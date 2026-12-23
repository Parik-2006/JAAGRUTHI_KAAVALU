import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { requestShutoff } from "@/lib/server/services/commands";
import { auditRejected } from "@/lib/server/services/households";
import { fromDbError } from "@/lib/server/errors";
import { rateLimit } from "@/lib/server/ratelimit";

/** Emergency shut-off request. Membership is re-checked inside the database at execution
 *  time; repeated or concurrent requests return the same command. */
export const POST = route(z.object({
  deviceId: z.string().uuid(), idempotencyKey: z.string().min(8).max(80), alertId: z.string().uuid().nullable().optional(),
}), async (input) => {
  const u = await requireMember();
  await rateLimit(`shutoff:${u.id}`, 30, 60);
  try {
    const c = await requestShutoff(u.id, input.deviceId, input.idempotencyKey, input.alertId ?? null, u.membership.householdId);
    return { id: c.id, status: c.status, isSimulation: c.is_simulation, expiresAt: c.expires_at };
  } catch (e) {
    const err = fromDbError(e);
    if (err) await auditRejected(u.id, "command.request", "device", input.deviceId, err.code);
    throw e;
  }
});
