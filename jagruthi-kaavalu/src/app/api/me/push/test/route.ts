import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { rateLimit } from "@/lib/server/ratelimit";
import { sendTestPush } from "@/lib/server/services/notifications";

/** User-initiated TEST notification to the caller's own registered subscriptions only (3 per 10 min).
 *  "accepted" means the push service accepted it, not that this phone displayed it. */
export const POST = route(undefined, async () => {
  const u = await requireUser();
  await rateLimit(`pushtest:${u.id}`, 3, 600);
  return sendTestPush(u.id, (u.locale ?? "en") as "en" | "kn" | "hi");
});
