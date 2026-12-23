import { route } from "@/lib/server/api";
import { requireHouseholdAdmin } from "@/lib/server/auth";
import { regenerateInvitation } from "@/lib/server/services/households";
import { rateLimit } from "@/lib/server/ratelimit";

/** New link for a pending or expired invitation; the old link stops working immediately. */
export const POST = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  const u = await requireHouseholdAdmin();
  await rateLimit(`invite:${u.id}`, 20, 3600);   // shares the invitation budget
  return regenerateInvitation(u, params.id);
});
