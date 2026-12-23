import { Suspense } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FileText } from "lucide-react";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { tutorialState } from "@/lib/server/queries";
import { analyticsFromSearchParams, type PageSearchParams } from "@/lib/server/analytics/page";
import { Tour } from "@/components/Tour";
import { PeriodBar } from "@/components/analytics/PeriodBar";
import { RangeErrorState } from "@/components/analytics/RangeErrorState";
import { ExportLinks } from "@/components/analytics/ExportLinks";
import { AlertsSection, CommandsSection, CoverageSection, EnvironmentSection, GasSection, NotificationsSection, PracticeBanner, SummaryStats } from "@/components/analytics/Sections";
import { SectionNav } from "@/components/analytics/SectionNav";

/** Household analytics (administrators): one period and data source for every section, from the URL. */
export default async function AnalyticsPage({ searchParams }: { searchParams: PageSearchParams }) {
  const user = await requireHouseholdAdminPage();
  const [t, done, res] = await Promise.all([getTranslations("an"), tutorialState(user.id), analyticsFromSearchParams(user, await searchParams)]);
  if (!res.ok) return <RangeErrorState code={res.error} />;
  const a = res.data;
  const q = new URLSearchParams({ range: a.range.preset, ...(a.range.preset === "custom" ? { from: istDay(a.range.from), to: istDay(a.range.to, true) } : {}) });
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="muted text-sm">{t("intro")}</p>
        <Tour tourKey="analytics" completed={done.includes("analytics")} />
      </div>
      <Suspense><PeriodBar range={a.range.preset} from={a.range.from} to={a.range.to} source={a.source} available={a.available} latest={a.sensor.summary?.lastReadingAt ?? null} /></Suspense>
      {a.source === "practice" && <PracticeBanner />}
      <SectionNav items={[
        { id: "summary", label: t("navSummary") }, { id: "gas", label: t("secGas") }, { id: "environment", label: t("secEnv") }, { id: "connection", label: t("navConnection") },
        { id: "alerts", label: t("secAlerts") }, { id: "notifications", label: t("notifTitle") }, { id: "commands", label: t("cmdTitle") }, { id: "exports", label: t("secReports") },
      ]} />
      <section id="summary" aria-labelledby="s-sum" className="scroll-mt-24 space-y-2"><h2 id="s-sum" className="section-title">{t("navSummary")}</h2><SummaryStats a={a} /></section>
      <section id="gas" aria-labelledby="s-gas" className="scroll-mt-24 space-y-2"><h2 id="s-gas" className="section-title">{t("secGas")}</h2><GasSection a={a} /></section>
      <section id="environment" aria-labelledby="s-env" className="scroll-mt-24 space-y-2"><h2 id="s-env" className="section-title">{t("secEnv")}</h2><EnvironmentSection a={a} /></section>
      <section id="connection" aria-labelledby="s-av" className="scroll-mt-24 space-y-2"><h2 id="s-av" className="section-title">{t("secAvail")}</h2><CoverageSection a={a} /></section>
      <section id="alerts" aria-labelledby="s-al" className="scroll-mt-24 space-y-2"><h2 id="s-al" className="section-title">{t("secAlerts")}</h2><AlertsSection a={a} /></section>
      <div id="notifications" className="scroll-mt-24"><NotificationsSection a={a} /></div>
      <div id="commands" className="scroll-mt-24"><CommandsSection a={a} limit={5} /></div>
      <section id="exports" className="card scroll-mt-24 space-y-3 p-4" aria-labelledby="s-ex" data-tour="analytics-8">
        <h2 id="s-ex" className="section-title">{t("secReports")}</h2>
        <Link href={`/app/manage/reports?${q}`} className="btn btn-soft btn-sm"><FileText size={16} aria-hidden />{t("openReport")}</Link>
        <ExportLinks query={q.toString()} />
      </section>
    </div>
  );
}

function istDay(iso: string, endExclusive = false) {
  return new Date(Date.parse(iso) - (endExclusive ? 1 : 0) + 5.5 * 3600_000).toISOString().slice(0, 10);
}
