import { route } from "@/lib/server/api";
import { requireHouseholdAdmin, requireRecentAuth } from "@/lib/server/auth";
import { auditRejected, initiateTransfer } from "@/lib/server/services/households";
import { rateLimit } from "@/lib/server/ratelimit";
import { fromDbError } from "@/lib/server/errors";

/** Proposes this member as the next administrator. Requires a password re-entry within the
 *  last 10 minutes; nothing changes until the member accepts (POST /api/household/transfers/[id]). */
export const POST = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  const u = await requireHouseholdAdmin();
  await requireRecentAuth();
  await rateLimit(`transfer:${u.id}`, 5, 3600);
  try {
    return { transferId: await initiateTransfer(u, u.membership.householdId, params.id) };
  } catch (e) {
    const err = fromDbError(e);
    if (err) await auditRejected(u.id, "household.transfer_initiated", "user", params.id, err.code);
    throw e;
  }
});
