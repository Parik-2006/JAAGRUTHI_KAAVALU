import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { asService } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";

export const POST = route(z.object({
  deviceId: z.string().uuid(), name: z.string().trim().min(2).max(80), intervalMs: z.number().int().min(500).max(600000).default(2500),
  softwareSim: z.boolean().default(false), notes: z.string().max(2000).optional(), keep: z.boolean().default(true),
}), async (i) => {
  const u = await requireSystemAdmin();
  return asService(async (tx) => {
    const [d] = await tx`select id, kind, household_id from public.devices where id = ${i.deviceId}`;
    if (!d || d.kind !== "physical") throw new AppError("SIMULATION_ISOLATION", 403);
    const [h] = d.household_id ? await tx`select research_consent from public.households where id = ${d.household_id}` : [{ research_consent: true }];
    if (!h?.research_consent) throw new AppError("RESEARCH_CONSENT_REQUIRED", 403);
    await tx`update public.test_sessions set ended_at = now() where device_id = ${i.deviceId} and ended_at is null`;
    const [s] = await tx`insert into public.test_sessions (device_id, household_id, name, interval_ms, software_leak_simulation, notes, keep_high_resolution, started_by)
      values (${i.deviceId}, ${d.household_id}, ${i.name}, ${i.intervalMs}, ${i.softwareSim}, ${i.notes ?? null}, ${i.keep}, ${u.id}) returning id`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id) values (${u.id}, 'user', 'research.session_start', 'session', ${s!.id})`;
    return { id: s!.id as string };
  });
});
