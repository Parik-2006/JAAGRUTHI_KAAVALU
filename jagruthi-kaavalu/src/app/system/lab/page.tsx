import { getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { sysDevices, sysSessions } from "@/lib/server/system";
import { tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { LabClient } from "@/components/system/LabClient";

export default async function LabPage() {
  const user = (await requireSystemPageUser());
  const [t, devices, sessions, done] = await Promise.all([getTranslations("sys"), sysDevices(user), sysSessions(user), tutorialState(user.id)]);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("lab")}</h1>
      <div className="flex items-center gap-2"><p className="flex-1 rounded-xl bg-warn-soft p-3 text-sm text-warn">{t("supervise")}</p>
        <Tour tourKey="sys_lab" completed={done.includes("sys_lab")} /></div>
      <LabClient devices={devices.filter((d) => d.kind === "physical").map((d) => ({ id: d.id, serial: d.serial }))} sessions={sessions} />
    </div>
  );
}
