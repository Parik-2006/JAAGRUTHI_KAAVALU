import { z } from "zod";
import { route } from "@/lib/server/api";
import { authMode, localResetPassword } from "@/lib/server/auth";
import { passwordSchema } from "@/lib/schemas/forms";
import { clientSource, rateLimit, sourceLimit } from "@/lib/server/ratelimit";
import { AppError } from "@/lib/server/errors";

export const POST = route(z.object({ token: z.string().min(20).max(100), password: passwordSchema }), async ({ token, password }, { req }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  await rateLimit(`reset:src:${clientSource(req.headers)}`, sourceLimit(20), 900);
  await localResetPassword(token, password);   // single-use, 1 h, signs out every session
  return { reset: true };
});
