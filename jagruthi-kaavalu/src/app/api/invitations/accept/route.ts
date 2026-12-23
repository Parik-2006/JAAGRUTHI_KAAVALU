import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { acceptInvitation, auditRejected } from "@/lib/server/services/households";
import { fromDbError } from "@/lib/server/errors";
import { rateLimit } from "@/lib/server/ratelimit";
import { sha256 } from "@/lib/server/crypto";

export const POST = route(z.object({ token: z.string().min(20).max(100) }), async ({ token }) => {
  const u = await requireUser();
  await rateLimit(`accept:${u.id}`, 10, 900);
  try {
    return { householdId: await acceptInvitation(u, token) };
  } catch (e) {
    const err = fromDbError(e);
    if (err) await auditRejected(u.id, "invitation.accept", "invitation", sha256(token).slice(0, 12), err.code);
    throw e;
  }
});
