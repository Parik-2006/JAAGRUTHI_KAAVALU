import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";

export const POST = route(z.object({ consent: z.boolean() }), async ({ consent }) => {
  const u = await requireMember(true);
  await asUser(u.id, (tx) => tx`select public.set_research_consent(${u.membership.householdId}, ${consent})`);
  return { ok: true };
});
