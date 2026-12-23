import { route } from "@/lib/server/api";
import { registerSchema } from "@/lib/schemas/forms";
import { authMode, localSignUp } from "@/lib/server/auth";
import { clientSource, emailKey, rateLimit, sourceLimit } from "@/lib/server/ratelimit";
import { AppError } from "@/lib/server/errors";

export const POST = route(registerSchema, async (input, { req }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  await rateLimit(`register:src:${clientSource(req.headers)}`, sourceLimit(10), 3600);
  await rateLimit(`register:email:${emailKey(input.email)}`, 3, 3600);   // limits mail flooding of one address
  await localSignUp(input);
  return { checkEmail: true };
});
