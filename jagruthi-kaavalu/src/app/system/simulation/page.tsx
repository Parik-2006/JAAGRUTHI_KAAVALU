import { getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { tutorialState } from "@/lib/server/queries";
import { asService } from "@/lib/server/db";
import { Tour } from "@/components/Tour";
import { SimLab } from "@/components/system/SimLab";
import { SCENARIOS } from "@/simulation/scenarios";

export default async function SimulationPage() {
  const user = (await requireSystemPageUser());
  const [done, t] = await Promise.all([tutorialState(user.id), getTranslations("sys")]);
  const [running] = await asService((tx) => tx`select s.id from public.simulation_sessions s join public.devices d on d.id = s.device_id
    where d.household_id is null and s.status in ('running', 'paused') order by s.started_at desc limit 1`);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("simulation")}</h1>
      <div className="flex justify-end"><Tour tourKey="sys_simulation" completed={done.includes("sys_simulation")} /></div>
      <SimLab scenarios={SCENARIOS.map((s) => ({ id: s.id, key: s.key, steps: s.steps }))} initialSession={(running?.id as string) ?? null} />
    </div>
  );
}
