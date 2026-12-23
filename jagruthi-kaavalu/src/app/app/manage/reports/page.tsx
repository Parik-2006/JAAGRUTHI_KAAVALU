import { Suspense } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Printer } from "lucide-react";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { familyData, tutorialState } from "@/lib/server/queries";
import { analyticsFromSearchParams, insightInput, type PageSearchParams } from "@/lib/server/analytics/page";
import { householdInsights } from "@/lib/domain/insights";
import { Tour } from "@/components/Tour";
import { BrandLogo } from "@/components/branding/BrandLogo";
import { PeriodBar } from "@/components/analytics/PeriodBar";
import { RangeErrorState } from "@/components/analytics/RangeErrorState";
import { ExportLinks } from "@/components/analytics/ExportLinks";
import { SectionNav } from "@/components/analytics/SectionNav";
import { AlertsSection, CommandsSection, CoverageSection, EnvironmentSection, GasSection, InsightsList, NotificationsSection, SummaryStats } from "@/components/analytics/Sections";

/** Household monitoring report for one period, on screen (responsive). Printing uses the
 *  dedicated A4 document /print/household-report with the same data; this page never applies
 *  print-only sizes to its own charts. It is a summary of recorded data from an academic
 *  prototype, deliberately not called a certificate, and it lists its own limitations. */
export default async function ReportPage({ searchParams }: { searchParams: PageSearchParams }) {
  const user = await requireHouseholdAdminPage();
  const sp = await searchParams;
  const [t, f, done, fam, res] = await Promise.all([getTranslations("an"), getFormatter(), tutorialState(user.id), familyData(user as never),
    analyticsFromSearchParams(user, sp)]);
  if (!res.ok) return <RangeErrorState code={res.error} />;
  const a = res.data;
  const fmt = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const q = new URLSearchParams(Object.entries(sp).filter(([k, v]) => ["range", "from", "to", "source"].includes(k) && typeof v === "string") as [string, string][]);
  const exportQ = new URLSearchParams([...q].filter(([k]) => k !== "source"));
  const printHref = `/print/household-report?${q}`;
  return (
    <div className="space-y-4">
      {/* Ctrl+P on this screen page: point to the A4 document instead of printing a screen layout */}
      <p className="hidden print:block">{t("printUseDocument")}</p>
      <div className="space-y-4 print:hidden">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Link href={printHref} className="btn btn-primary btn-sm" data-tour="reports-0"><Printer size={16} aria-hidden />{t("print")}</Link>
          <Tour tourKey="reports" completed={done.includes("reports")} />
        </div>
        <Suspense><PeriodBar range={a.range.preset} from={a.range.from} to={a.range.to} source={a.source} available={a.available} latest={a.sensor.summary?.lastReadingAt ?? null} /></Suspense>

        <article className="space-y-5" aria-labelledby="rep-h">
          <header className="card flex flex-wrap items-center gap-4 p-4 sm:p-5" data-tour="reports-1">
            <BrandLogo size={64} />
            <div className="min-w-0 flex-1">
              <p className="eyebrow">{t("reportEyebrow")}</p>
              <h2 id="rep-h" className="text-xl font-bold leading-snug [overflow-wrap:anywhere]">{t("reportTitle", { name: fam.household.name })}</h2>
              <p className="text-sm">{t("periodShown", { from: fmt(a.range.from), to: fmt(a.range.to) })} · {t("timesIST")}</p>
              <p className="muted text-xs">{t("generated", { time: fmt(a.generatedAt) })} · {t(a.source === "practice" ? "reportSourcePractice" : "reportSourcePhysical")}</p>
            </div>
          </header>
          <p role="note" className="notice notice-warn text-sm" data-tour="reports-2">{t("reportDisclaimer")}</p>
          <SectionNav items={[
            { id: "r-sum", label: t("navSummary") }, { id: "r-gas", label: t("secGas") }, { id: "r-env", label: t("secEnv") }, { id: "r-av", label: t("navConnection") },
            { id: "r-al", label: t("secAlerts") }, { id: "r-not", label: t("notifTitle") }, { id: "r-cmd", label: t("cmdTitle") }, { id: "r-exp", label: t("secReports") },
          ]} />

          <section id="r-sum" className="scroll-mt-24 space-y-2.5" aria-labelledby="r-sum-h"><h3 id="r-sum-h" className="section-title">{t("reportSummary")}</h3><SummaryStats a={a} /></section>
          <InsightsList insights={householdInsights(insightInput(a, fam.invitations))} />
          <section className="space-y-2" aria-labelledby="r-dev">
            <h3 id="r-dev" className="section-title">{t("reportDevice")}</h3>
            {a.device ? (
              <dl className="card grid gap-x-4 gap-y-1.5 p-4 text-sm sm:grid-cols-2">
                <div><dt className="muted">{t("devName")}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{a.device.name} · <span className="font-mono text-xs">{a.device.serial}</span></dd></div>
                <div><dt className="muted">{t("devType")}</dt><dd className="font-semibold">{a.device.kind === "physical" ? t("kindPhysical") : t("kindVirtual")}</dd></div>
                <div><dt className="muted">{t("lastComm")}</dt><dd className="font-semibold">{a.device.lastSeenAt ? fmt(a.device.lastSeenAt) : t("noReport")}</dd></div>
                <div><dt className="muted">{t("readings")}</dt><dd className="font-semibold">{f.number(a.sensor.summary?.readings ?? 0)} ({t("validReadings")}: {f.number(a.sensor.summary?.validGas ?? 0)})</dd></div>
              </dl>
            ) : <p className="text-sm">{t("coverageReason_no_device")}</p>}
          </section>
          <section id="r-gas" className="scroll-mt-24 space-y-2" aria-labelledby="r-gas-h"><h3 id="r-gas-h" className="section-title">{t("secGas")}</h3><GasSection a={a} /></section>
          <section id="r-env" className="scroll-mt-24 space-y-2" aria-labelledby="r-env-h"><h3 id="r-env-h" className="section-title">{t("secEnv")}</h3><EnvironmentSection a={a} /></section>
          <section id="r-av" className="scroll-mt-24 space-y-2" aria-labelledby="r-av-h"><h3 id="r-av-h" className="section-title">{t("secAvail")}</h3><CoverageSection a={a} /></section>
          <section id="r-al" className="scroll-mt-24 space-y-2" aria-labelledby="r-al-h"><h3 id="r-al-h" className="section-title">{t("secAlerts")}</h3><AlertsSection a={a} /></section>
          <div id="r-not" className="scroll-mt-24"><NotificationsSection a={a} /></div>
          <div id="r-cmd" className="scroll-mt-24"><CommandsSection a={a} limit={15} /></div>
          <section className="card space-y-1.5 p-4 text-sm" aria-labelledby="r-lim" data-tour="reports-3">
            <h3 id="r-lim" className="section-title">{t("reportLimits")}</h3>
            <ul className="list-disc space-y-1 pl-5">
              {(["lim1", "lim2", "lim3", "lim4", "lim5", "lim6"] as const).map((k) => <li key={k}>{t(k)}</li>)}
            </ul>
          </section>
        </article>
        <section id="r-exp" className="card scroll-mt-24 p-4" data-tour="reports-4"><ExportLinks query={exportQ.toString()} /></section>
      </div>
    </div>
  );
}
