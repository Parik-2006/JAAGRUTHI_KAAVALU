import { route } from "@/lib/server/api";
import { localResendVerification, requireUser } from "@/lib/server/auth";
import { rateLimit } from "@/lib/server/ratelimit";

export const POST = route(undefined, async () => {
  const u = await requireUser();
  if (u.emailVerified) return { alreadyVerified: true };
  await rateLimit(`resend:${u.id}`, 3, 900);
  await localResendVerification(u.id, u.email);
  return { sent: true };
});
