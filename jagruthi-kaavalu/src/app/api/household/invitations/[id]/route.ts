import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { managementAction, revokeInvitation } from "@/lib/server/services/households";
import { z } from "zod";

/** Cancel (revoke) a pending invitation of the caller's own household. */
export const DELETE = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  const id = z.string().uuid().safeParse(params.id).success ? params.id : "00000000-0000-0000-0000-000000000000";
  const u = await requireMember();
  await managementAction(u, "invitation.revoke", "invitation", params.id, (a) => revokeInvitation(a, id));
  return { ok: true };
});
