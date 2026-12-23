import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";

export const POST = route(undefined, async () => {
  const u = await requireSystemAdmin();
  const [r] = await asUser(u.id, (tx) => tx`select public.purge_old_readings(30) as n`);
  return { deleted: Number(r!.n) };
});
