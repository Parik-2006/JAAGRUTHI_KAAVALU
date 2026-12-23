import { z } from "zod";
import { route } from "@/lib/server/api";
import { authMode, changePassword, requireUser } from "@/lib/server/auth";
import { passwordSchema } from "@/lib/schemas/forms";
import { AppError } from "@/lib/server/errors";

/** Change password (current password required). Signs out every other session. */
export const POST = route(z.object({ current: z.string().min(1).max(128), next: passwordSchema }).strict(), async ({ current, next }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  if (current === next) throw new AppError("PASSWORD_UNCHANGED", 422);
  await changePassword(await requireUser(), current, next);
  return { ok: true };
});
