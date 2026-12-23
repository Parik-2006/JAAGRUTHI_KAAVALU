import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { pairDevice } from "@/lib/server/services/households";

export const POST = route(z.object({ code: z.string().trim().min(6).max(20) }), async ({ code }) => {
  const u = await requireMember(true);
  return { deviceId: await pairDevice(u, u.membership.householdId, code) };
});
