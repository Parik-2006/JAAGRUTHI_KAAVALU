import { route } from "@/lib/server/api";
import { authMode, otherSessionCount, requireUser, revokeOtherSessions } from "@/lib/server/auth";
import { supabaseServer } from "@/lib/server/supabase";

/** How many other devices are signed in (no session identifiers are ever returned). */
export const GET = route(undefined, async () => {
  const u = await requireUser();
  return { others: authMode() === "local" ? await otherSessionCount(u) : null };
});

/** Sign out of every other device. */
export const DELETE = route(undefined, async () => {
  const u = await requireUser();
  if (authMode() === "supabase") {
    await (await supabaseServer()).auth.signOut({ scope: "others" });
    return { revoked: null };
  }
  return { revoked: await revokeOtherSessions(u) };
});
