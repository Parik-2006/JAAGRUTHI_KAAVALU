import { requireSystemPageUser } from "@/lib/server/auth";
import { sysAnalysis, sysDevices } from "@/lib/server/system";
import { tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { DevicePicker } from "@/components/system/DevicePicker";
import { AnalysisCharts } from "@/components/system/AnalysisCharts";
import { EmptyState } from "@/components/ui/EmptyState";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

const RANGES = { "60": "1 h", "1440": "24 h", "10080": "7 d" } as const;

export default async function AnalysisPage({ searchParams }: { searchParams: Promise<{ device?: string; minutes?: string }> }) {
  const user = (await requireSystemPageUser());
  const sp = await searchParams;
  const [t, all, done] = await Promise.all([getTranslations("sys"), sysDevices(user), tutorialState(user.id)]);
  const devices = all.filter((d) => d.kind === "physical" || !d.householdRef);
  const sel = sp.device ?? devices[0]?.id ?? null;
  const minutes = sp.minutes && sp.minutes in RANGES ? sp.minutes : "1440";
  const data = sel ? await sysAnalysis(user, sel, Number(minutes)) : null;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("analysis")}</h1>
      <div className="flex flex-wrap items-center gap-2">
        {devices.length > 0 && <DevicePicker devices={devices} value={sel} />}
        <nav className="flex gap-1">{Object.entries(RANGES).map(([m, l]) => <Link key={m} href={`/system/analysis?device=${sel}&minutes=${m}`} className={`btn min-h-11 px-3 text-sm ${m === minutes ? "btn-primary" : "btn-secondary"}`}>{l}</Link>)}</nav>
        <span className="ml-auto"><Tour tourKey="sys_analysis" completed={done.includes("sys_analysis")} /></span>
      </div>
      {data ? <AnalysisCharts data={data} /> : <EmptyState title={t("noDevices")} />}
    </div>
  );
}
