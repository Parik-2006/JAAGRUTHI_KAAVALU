import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";

export const POST = route(z.object({ tour: z.string().regex(/^[a-z0-9_.-]{1,64}$/), step: z.number().int().min(0).max(50), completed: z.boolean() }),
  async ({ tour, step, completed }) => {
    const u = await requireUser();
    await asUser(u.id, (tx) => tx`insert into public.tutorial_progress (user_id, tour_key, last_step, completed_at)
      values (${u.id}, ${tour}, ${step}, ${completed ? new Date() : null})
      on conflict (user_id, tour_key) do update set last_step = excluded.last_step,
        completed_at = coalesce(excluded.completed_at, tutorial_progress.completed_at), updated_at = now()`);
    return { ok: true };
  });

/** Resets page tours only; preparedness checklist and practice completions are separate (/api/me/progress). */
export const DELETE = route(undefined, async () => {
  const u = await requireUser();
  await asUser(u.id, (tx) => tx`delete from public.tutorial_progress where user_id = ${u.id}
    and tour_key not like 'checklist.%' and tour_key not like 'practice.%'`);
  return { ok: true };
});
