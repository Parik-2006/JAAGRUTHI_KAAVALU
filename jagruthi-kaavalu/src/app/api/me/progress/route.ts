import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { CHECKLIST_KEYS } from "@/lib/domain/preparedness";
import { PRACTICE } from "@/lib/domain/practice";

/** Personal preparedness-checklist items and guided-practice completions (educational progress only).
 *  Stored as the caller's own tutorial_progress rows; keys are allow-listed. */
export const POST = route(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checklist"), key: z.enum(CHECKLIST_KEYS as [string, ...string[]]), completed: z.boolean() }).strict(),
  z.object({ kind: z.literal("practice"), key: z.enum(PRACTICE.map((p) => p.id) as [string, ...string[]]), completed: z.literal(true) }).strict(),
]), async ({ kind, key, completed }) => {
  const u = await requireUser();
  const tour = `${kind}.${key}`;
  await asUser(u.id, (tx) => completed
    ? tx`insert into public.tutorial_progress (user_id, tour_key, last_step, completed_at) values (${u.id}, ${tour}, 0, now())
        on conflict (user_id, tour_key) do update set completed_at = now(), updated_at = now()`
    : tx`delete from public.tutorial_progress where user_id = ${u.id} and tour_key = ${tour}`);
  return { ok: true };
});

/** Resets the caller's own checklist (practice completions are kept as a record of what was done). */
export const DELETE = route(undefined, async () => {
  const u = await requireUser();
  await asUser(u.id, (tx) => tx`delete from public.tutorial_progress where user_id = ${u.id} and tour_key like 'checklist.%'`);
  return { ok: true };
});
