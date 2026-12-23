import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { managementAction, registerHouseholdDevice } from "@/lib/server/services/households";

/** Household administrator: register and pair a new physical sensor unit for the caller's own household.
 *  The household is taken from the server-side membership, never from the request. The device secret
 *  is in this response only (no-store); members are refused and the refusal is audited. */
export const POST = route(z.object({ name: z.string().trim().min(1).max(40) }), async ({ name }) => {
  const u = await requireMember();
  return managementAction(u, "device.register", "device", "new", (admin) => registerHouseholdDevice(admin, name));
});
