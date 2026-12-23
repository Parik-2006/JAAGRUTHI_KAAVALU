import { NextResponse, type NextRequest } from "next/server";
import { supabaseServer } from "@/lib/server/supabase";
import { safeNext } from "@/lib/safe-redirect";

/** Supabase Auth OAuth / email-link callback (AUTH_MODE=supabase). Pending live verification. */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const next = safeNext(req.nextUrl.searchParams.get("next"));
  if (code) {
    const sb = await supabaseServer();
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, req.url));
  }
  return NextResponse.redirect(new URL("/auth/login?error=oauth", req.url));
}
