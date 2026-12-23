import { z } from "zod";
import { cookies } from "next/headers";
import { route } from "@/lib/server/api";
import { getCurrentUser, requireUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { LOCALE_COOKIE } from "@/i18n/config";

export const GET = route(undefined, async () => getCurrentUser());

export const PATCH = route(z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  locale: z.enum(["en", "kn", "hi"]).optional(),
  largeText: z.boolean().optional(), reducedMotion: z.boolean().optional(), notifyPush: z.boolean().optional(),
  notifyInfo: z.boolean().optional(), notifyConnectivity: z.boolean().optional(),
}).strict(), async (input) => {
  if (input.locale) (await cookies()).set(LOCALE_COOKIE, input.locale, { path: "/", maxAge: 31536000, sameSite: "lax" });
  const u = await getCurrentUser();
  if (!u) return { ok: true }; // language can be chosen before login
  await asUser(u.id, async (tx) => {
    if (input.displayName !== undefined) await tx`update public.profiles set display_name = ${input.displayName} where id = ${u.id}`;
    if (input.locale !== undefined) await tx`update public.profiles set locale = ${input.locale} where id = ${u.id}`;
    if (input.largeText !== undefined || input.reducedMotion !== undefined || input.notifyPush !== undefined
        || input.notifyInfo !== undefined || input.notifyConnectivity !== undefined) {
      await tx`insert into public.user_preferences (user_id) values (${u.id}) on conflict do nothing`;
      await tx`update public.user_preferences set
        large_text = coalesce(${input.largeText ?? null}, large_text),
        reduced_motion = coalesce(${input.reducedMotion ?? null}, reduced_motion),
        notify_push = coalesce(${input.notifyPush ?? null}, notify_push),
        notify_info = coalesce(${input.notifyInfo ?? null}, notify_info),
        notify_connectivity = coalesce(${input.notifyConnectivity ?? null}, notify_connectivity), updated_at = now()
        where user_id = ${u.id}`;
    }
  });
  return { ok: true };
});

export const DELETE = route(undefined, async () => { await requireUser(); return { ok: true }; });
