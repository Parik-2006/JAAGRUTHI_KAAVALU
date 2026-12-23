import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { createVirtualDevice } from "@/lib/server/services/households";

export const POST = route(undefined, async () => {
  const u = await requireMember(true);
  return { deviceId: await createVirtualDevice(u, u.membership.householdId) };
});
