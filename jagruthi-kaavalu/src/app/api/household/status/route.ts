import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { householdStatus } from "@/lib/server/queries";
import { stopAbandonedSimulations } from "@/lib/server/services/simulation";

export const dynamic = "force-dynamic";
export const GET = route(undefined, async () => {
  const u = await requireMember();
  await stopAbandonedSimulations(u.membership.householdId);
  return householdStatus(u);
});
