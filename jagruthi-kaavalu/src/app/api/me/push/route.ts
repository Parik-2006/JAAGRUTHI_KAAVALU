import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { asService } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { rateLimit } from "@/lib/server/ratelimit";
import { myPushState, saveSubscription } from "@/lib/server/services/notifications";
import { pushEndpointAllowed } from "@/lib/domain/push";

const endpoint = z.string().url().startsWith("https://").max(1000);
const sub = z.object({ endpoint, keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }), expirationTime: z.number().nullable().optional() });

/** Registers this browser's push subscription for the signed-in person. Only known push-service hosts
 *  are accepted (the server will later POST to this URL). */
export const POST = route(sub, async (s, { req }) => {
  const u = await requireUser();
  await rateLimit(`pushsub:${u.id}`, 20, 600);
  if (!pushEndpointAllowed(s.endpoint)) throw new AppError("PUSH_ENDPOINT_NOT_ALLOWED", 422);
  await asService((tx) => saveSubscription(tx, u.id, { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, ua: req.headers.get("user-agent")?.slice(0, 200) }));
  return { ok: true };
});

/** Readiness of the caller's push set-up. The endpoint (if given) is only compared, never returned. */
export const PUT = route(z.object({ endpoint: endpoint.optional() }).strict(), async ({ endpoint: ep }) => {
  const u = await requireUser();
  return myPushState(u.id, ep);
});

export const DELETE = route(z.object({ endpoint: z.string().url() }), async ({ endpoint }) => {
  const u = await requireUser();
  await asService((tx) => tx`update public.notification_subscriptions set revoked_at = now() where endpoint = ${endpoint} and user_id = ${u.id}`);
  return { ok: true };
});
