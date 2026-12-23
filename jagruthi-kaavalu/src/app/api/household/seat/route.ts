import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireHouseholdAdmin } from "@/lib/server/auth";
import { setAdminSeat } from "@/lib/server/services/households";

/** Whether the administrator also uses one of the household's three family seats. */
export const POST = route(z.object({ occupies: z.boolean() }).strict(), async ({ occupies }) => {
  const u = await requireHouseholdAdmin();
  await setAdminSeat(u, u.membership.householdId, occupies);
  return { ok: true };
});
