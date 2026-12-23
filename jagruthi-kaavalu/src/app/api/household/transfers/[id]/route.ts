import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireHouseholdAdmin, requireMember } from "@/lib/server/auth";
import { cancelTransfer, respondTransfer } from "@/lib/server/services/households";
import { rateLimit } from "@/lib/server/ratelimit";

/** The proposed member accepts or declines (the database checks it is really them). */
export const POST = route<z.ZodObject<{ accept: z.ZodBoolean }>, { id: string }>(z.object({ accept: z.boolean() }).strict(), async ({ accept }, { params }) => {
  const u = await requireMember();
  await rateLimit(`transfer-respond:${u.id}`, 10, 900);
  await respondTransfer(u, params.id, accept);
  return { ok: true };
});

/** The administrator withdraws a pending proposal. */
export const DELETE = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  await cancelTransfer(await requireHouseholdAdmin(), params.id);
  return { ok: true };
});
