import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Download, Printer } from "lucide-react";
import { requireSystemPageUser } from "@/lib/server/auth";
import { tutorialState } from "@/lib/server/queries";
import { PageHead, PeriodLinks, Section } from "@/components/system/Platform";

export const dynamic = "force-dynamic";
const DATASETS = ["devices", "firmware", "incidents", "notifications", "coverage", "households"] as const;

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await requireSystemPageUser();
  const key = ["24h", "7d", "30d"].includes((await searchParams).range ?? "") ? (await searchParams).range! : "7d";
  const [t, done] = await Promise.all([getTranslations("plat"), tutorialState(user.id)]);
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.reports")} intro={t("rp.intro")} tourKey="plat_reports" tourDone={done.includes("plat_reports")} />
      <PeriodLinks path="/system/reports" current={key} />
      <Section title={t("pr.title")} explain={t("rp.printHint")} tour="plat_reports-0">
        <Link href={`/platform-report?range=${key}`} className="btn btn-primary min-h-11"><Printer size={18} aria-hidden />{t("rp.print")}</Link>
      </Section>
      <Section title={t("rp.csv")} explain={t("rp.csvNote")} tour="plat_reports-1">
        <ul className="grid gap-3 md:grid-cols-2">
          {DATASETS.map((d) => (
            <li key={d} className="flex min-w-0 flex-col gap-2 rounded-card border border-line p-3.5">
              <p className="font-semibold">{t(`rp.ds.${d}.t`)}</p>
              <p className="muted flex-1 text-sm">{t(`rp.ds.${d}.d`)}</p>
              <a href={`/api/system/export/${d}?range=${key}`} className="btn btn-secondary btn-sm min-h-11 self-start" download><Download size={16} aria-hidden />{t("rp.download")}</a>
            </li>
          ))}
        </ul>
      </Section>
      <p className="muted text-sm" data-tour="plat_reports-2">{t("prototype")}</p>
    </div>
  );
}
