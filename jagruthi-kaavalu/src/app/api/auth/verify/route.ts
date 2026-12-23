import { z } from "zod";
import { route } from "@/lib/server/api";
import { authMode, localVerifyEmail } from "@/lib/server/auth";
import { clientSource, rateLimit, sourceLimit } from "@/lib/server/ratelimit";
import { AppError } from "@/lib/server/errors";

export const POST = route(z.object({ token: z.string().min(20).max(100) }), async ({ token }, { req }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  await rateLimit(`verify:src:${clientSource(req.headers)}`, sourceLimit(30), 900);
  await localVerifyEmail(token);   // single-use, 24 h
  return { verified: true };
});
