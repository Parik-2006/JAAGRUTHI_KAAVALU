"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle, ChevronRight, FlaskConical, Info } from "lucide-react";
import type { HouseholdAnalytics } from "@/lib/server/analytics/service";
import type { Insight } from "@/lib/domain/insights";

/* Chart-free summary components, kept apart from the chart sections so pages that only show
 * summaries (Overview) do not load the charting library. */
type A = HouseholdAnalytics;
export const pct = (f: ReturnType<typeof useFormatter>, v: number | null) => (v === null ? null : `${f.number(v, { maximumFractionDigits: 1 })} %`);

/** "1 h 5 min", "4 min 10 s", "35 s" in the current language. */
export function useDuration() {
  const t = useTranslations("an");
  return (ms: number | null | undefined) => {
    if (ms === null || ms === undefined) return t("unavailable");
    const s = Math.round(ms / 1000);
    if (s < 60) return t("durS", { s });
    const m = Math.floor(s / 60);
    if (m < 60) return t("durMS", { m, s: s % 60 });
    const h = Math.floor(m / 60);
    if (h < 48) return t("durHM", { h, m: m % 60 });
    return t("durDH", { d: Math.floor(h / 24), h: h % 24 });
  };
}

export function Stat({ label, value, hint, tone = "default", href, icon, metric }: { label: string; value: string; hint?: string; tone?: "default" | "muted" | "warn"; href?: string; icon?: ReactNode; metric?: string }) {
  const body = (
    <>
      <span className="eyebrow flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]">{icon}<span className="min-w-0">{label}</span></span>
      <span className={`mt-1 block font-bold leading-tight [overflow-wrap:break-word] hyphens-auto ${tone === "muted" ? "text-ink-2 text-base" : tone === "warn" ? "text-warn text-xl" : "text-xl"}`}>{value}</span>
      {hint && <span className="muted mt-0.5 block text-xs leading-snug [overflow-wrap:anywhere]">{hint}</span>}
    </>
  );
  return href ? <Link href={href} className="card card-link block min-w-0 p-3.5" data-metric={metric}>{body}</Link> : <div className="card min-w-0 p-3.5" data-metric={metric}>{body}</div>;
}

export function PracticeBanner() {
  const t = useTranslations("an");
  return <p role="note" className="notice notice-info"><FlaskConical size={18} className="mt-0.5 shrink-0" aria-hidden />{t("practiceBanner")}</p>;
}

/** Headline numbers for the period. */
/** Headline numbers. `linkTo` (e.g. the Analytics page for the same period) makes each tile a
 *  link to the section that explains it. */
export function SummaryStats({ a, linkTo }: { a: A; linkTo?: string }) {
  const t = useTranslations("an");
  const f = useFormatter();
  const dur = useDuration();
  const c = a.coverage && a.coverage.reason === null ? a.coverage : null;
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" data-tour="analytics-1">
      <Stat metric="monitored" href={linkTo && `${linkTo}#connection`} label={t("monitored")} value={c ? pct(f, c.monitoredPct) ?? t("unavailable") : t("unavailable")} tone={c ? "default" : "muted"}
        hint={c ? t("measuredFor", { d: dur(c.totalMs) }) : a.coverage ? t(`coverageShort_${a.coverage.reason}`) : undefined} />
      <Stat metric="interruptions" href={linkTo && `${linkTo}#connection`} label={t("interruptions")} value={c ? f.number(c.interruptions) : t("unavailable")} tone={c ? (c.interruptions ? "warn" : "default") : "muted"}
        hint={c && c.longestGapMs !== null ? t("longest", { d: dur(c.longestGapMs) }) : undefined} />
      <Stat metric="incidents" href={linkTo && `${linkTo}#alerts`} label={t("incidents")} value={f.number(a.alerts.total)} hint={t("activeResolved", { active: a.alerts.active, resolved: a.alerts.resolved })} />
      <Stat metric="ack-median" href={linkTo && `${linkTo}#alerts`} label={t("ackMedian")} value={a.alerts.ack && a.alerts.ack.medianMs !== null ? dur(a.alerts.ack.medianMs) : t("noAckData")}
        tone={a.alerts.ack?.medianMs != null ? "default" : "muted"} hint={a.alerts.ack ? t("sample", { n: a.alerts.ack.acknowledged }) : t("ackPracticeShort")} />
    </div>
  );
}

export function InsightsList({ insights }: { insights: Insight[] }) {
  const t = useTranslations("insight");
  const ta = useTranslations("an");
  const f = useFormatter();
  const params = (p: Insight["params"]) => Object.fromEntries(Object.entries(p).map(([k, v]) =>
    [k, k === "since" ? f.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : v]));
  return (
    <section className="card p-4 sm:p-5" aria-labelledby="ins-h" data-tour="manage-3">
      <h2 id="ins-h" className="section-title">{ta("insightsTitle")}</h2>
      <p className="muted text-xs">{ta("insightsNote")}</p>
      {insights.length === 0 ? <p className="mt-3 text-sm">{ta("noInsights")}</p> : (
        <ul className="mt-3 space-y-2">
          {insights.map((i) => (
            <li key={i.id}>
              <Link href={i.href} className={`flex items-start gap-3 rounded-2xl border p-3 hover:bg-surface ${i.level === "attention" ? "border-gold/60 bg-gold-soft/40" : "border-line"}`}>
                <span className={`icon-tile h-9 w-9 rounded-[11px] ${i.level === "attention" ? "bg-gold-soft text-gold-text" : "bg-info-soft text-info"}`}>
                  {i.level === "attention" ? <AlertTriangle size={17} aria-hidden /> : <Info size={17} aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{t(`${i.id}.title`, params(i.params))}</span>
                  <span className="muted block text-sm">{t(`${i.id}.body`, params(i.params))}</span>
                  <span className="mt-0.5 block text-sm font-semibold text-accent">{t(`${i.id}.action`)}</span>
                </span>
                <ChevronRight size={18} className="mt-1 shrink-0 text-ink-2" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

