import { route } from "@/lib/server/api";
import { loginSchema } from "@/lib/schemas/forms";
import { authMode, localSignIn } from "@/lib/server/auth";
import { clientSource, rateLimit, sourceLimit } from "@/lib/server/ratelimit";
import { AppError } from "@/lib/server/errors";
import { asService } from "@/lib/server/db";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/i18n/config";

export const POST = route(loginSchema, async (input, { req }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  // per source (bounds spraying many accounts); per account limits live in localSignIn
  await rateLimit(`login:src:${clientSource(req.headers)}`, sourceLimit(30), 600);
  const uid = await localSignIn(input.email, input.password, req.headers.get("user-agent"), clientSource(req.headers));
  const [p] = await asService((tx) => tx`select locale from public.profiles where id = ${uid}`);
  if (p) (await cookies()).set(LOCALE_COOKIE, p.locale, { path: "/", maxAge: 31536000, sameSite: "lax" });
  return { ok: true };
});
