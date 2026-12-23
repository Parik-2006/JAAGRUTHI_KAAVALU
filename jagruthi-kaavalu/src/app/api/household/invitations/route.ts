import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { inviteMember } from "@/lib/server/services/households";
import { emailSchema } from "@/lib/schemas/forms";
import { rateLimit } from "@/lib/server/ratelimit";
import { AppError } from "@/lib/server/errors";

export const POST = route(z.object({ email: emailSchema }), async ({ email }) => {
  const u = await requireMember(true);
  if (!u.emailVerified) throw new AppError("EMAIL_NOT_VERIFIED", 403);
  await rateLimit(`invite:${u.id}`, 20, 3600);
  return inviteMember(u, email);
});
