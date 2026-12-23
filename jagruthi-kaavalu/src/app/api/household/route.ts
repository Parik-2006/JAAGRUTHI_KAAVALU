import { route } from "@/lib/server/api";
import { z } from "zod";
import { requireHouseholdAdmin, requireUser } from "@/lib/server/auth";
import { createHousehold, renameHousehold } from "@/lib/server/services/households";
import { nameSchema } from "@/lib/schemas/forms";
import { rateLimit } from "@/lib/server/ratelimit";

/** Create a household; the caller becomes its administrator (atomic in create_household()).
 *  A repeated submission of the same name returns the same household. */
export const POST = route(z.object({ name: nameSchema }).strict(), async ({ name }) => {
  const u = await requireUser();
  await rateLimit(`household-create:${u.id}`, 10, 3600);
  return { id: await createHousehold(u, name) };
});

/** Rename the caller's own household (administrator only). */
export const PATCH = route(z.object({ name: nameSchema }).strict(), async ({ name }) => {
  const u = await requireHouseholdAdmin();
  await renameHousehold(u, u.membership.householdId, name);
  return { ok: true };
});
