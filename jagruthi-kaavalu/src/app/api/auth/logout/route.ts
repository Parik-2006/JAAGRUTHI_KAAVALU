import { route } from "@/lib/server/api";
import { authMode, revokeCurrentSession } from "@/lib/server/auth";
import { supabaseServer } from "@/lib/server/supabase";

/** Signs out this browser. Local mode revokes the session server-side, so a copied cookie
 *  stops working too. Supabase mode signs out this session only ("local" scope). */
export const POST = route(undefined, async () => {
  if (authMode() === "supabase") await (await supabaseServer()).auth.signOut({ scope: "local" });
  else await revokeCurrentSession();
  return { ok: true };
});
