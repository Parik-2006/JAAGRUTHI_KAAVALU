import { z } from "zod";
import { route } from "@/lib/server/api";
import { authMode, localRequestReset } from "@/lib/server/auth";
import { clientSource, emailKey, rateLimit, sourceLimit } from "@/lib/server/ratelimit";
import { emailSchema } from "@/lib/schemas/forms";
import { AppError } from "@/lib/server/errors";

export const POST = route(z.object({ email: emailSchema }), async ({ email }, { req }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  await rateLimit(`forgot:src:${clientSource(req.headers)}`, sourceLimit(5), 900);
  await rateLimit(`forgot:email:${emailKey(email)}`, 3, 3600);   // identical for unknown emails
  await localRequestReset(email);
  return { sent: true }; // same response whether or not the account exists
});
