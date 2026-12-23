import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { asService } from "@/lib/server/db";

const schema = z.object({ action: z.enum(["stop", "label"]), label: z.enum(["ambient", "software_sim_warning", "sensor_fault", "warmup", "other"]).optional(),
  startsAt: z.string().datetime().optional(), endsAt: z.string().datetime().optional(), note: z.string().max(500).optional() });
export const POST = route<typeof schema, { id: string }>(schema, async (i, { params }) => {
  const u = await requireSystemAdmin();
  await asService(async (tx) => {
    if (i.action === "stop") await tx`update public.test_sessions set ended_at = now() where id = ${params.id} and ended_at is null`;
    if (i.action === "label" && i.label && i.startsAt && i.endsAt)
      await tx`insert into public.experiment_labels (session_id, starts_at, ends_at, label, note, labelled_by)
        values (${params.id}, ${i.startsAt}, ${i.endsAt}, ${i.label}, ${i.note ?? null}, ${u.id})`;
  });
  return { ok: true };
});
