import { z } from "zod";
import { route } from "@/lib/server/api";
import { authMode, reauthenticate, requireUser } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";

/** Password re-entry before a sensitive action (valid for 10 minutes on this session). */
export const POST = route(z.object({ password: z.string().min(1).max(128) }), async ({ password }) => {
  if (authMode() !== "local") throw new AppError("USE_SUPABASE_AUTH", 400);
  await reauthenticate(await requireUser(), password);
  return { ok: true };
});
