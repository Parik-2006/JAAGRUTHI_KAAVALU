import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { managementAction, removeMember } from "@/lib/server/services/households";
import { z } from "zod";

/** Remove a member from the caller's own household. The id in the URL is only ever applied
 *  to the caller's household; the database refuses anything else. Their account is kept. */
export const DELETE = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  const id = z.string().uuid().safeParse(params.id).success ? params.id : "00000000-0000-0000-0000-000000000000";
  const u = await requireMember();
  await managementAction(u, "member.remove", "user", params.id, (a) => removeMember(a, a.membership.householdId, id));
  return { ok: true };
});
