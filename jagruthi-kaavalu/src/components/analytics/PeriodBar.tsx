"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CalendarRange, Loader2 } from "lucide-react";

/** Reporting-period and data-source selector. State lives in the URL (?range=&from=&to=&source=),
 *  so every section (Overview, Analytics, Device, Reports) shows the same period, the browser
 *  back button works, and a newer selection always replaces an older one (server-rendered). */
export function PeriodBar({ range, from, to, source, available, latest, showSource = true }: {
  range: string; from: string; to: string; source: "physical" | "practice"; available: { physical: boolean; practice: boolean };
  latest: string | null; showSource?: boolean;
}) {
  const t = useTranslations("an");
  const f = useFormatter();
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [pending, start] = useTransition();
  const istDay = (iso: string, endExclusive = false) => {
    const d = new Date(new Date(iso).getTime() - (endExclusive ? 1 : 0) + 5.5 * 3600_000);
    return d.toISOString().slice(0, 10);
  };
  const [cf, setCf] = useState(istDay(from));
  const [ct, setCt] = useState(istDay(to, true));
  const href = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) { if (v === null) q.delete(k); else q.set(k, v); }
    return `${path}?${q.toString()}`;
  };
  const go = (patch: Record<string, string | null>) => start(() => router.push(href(patch), { scroll: false }));
  const fmt = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  return (
    <section className="card space-y-3 p-3.5 sm:p-4 print:hidden" aria-label={t("period")} data-tour="analytics-0">
      <div className="flex flex-wrap items-center gap-2">
        <nav className="segmented min-w-0 flex-1 flex-wrap" aria-label={t("period")}>
          {(["24h", "7d", "30d"] as const).map((r) => (
            <Link key={r} href={href({ range: r, from: null, to: null })} scroll={false} aria-current={range === r ? "true" : undefined}>{t(`p${r}`)}</Link>
          ))}
          <Link href={href({ range: "custom", from: cf, to: ct })} scroll={false} aria-current={range === "custom" ? "true" : undefined}>{t("pCustom")}</Link>
        </nav>
        {pending && <Loader2 size={18} className="animate-spin text-ink-2" aria-label={t("loading")} />}
      </div>
      {range === "custom" && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); go({ range: "custom", from: cf, to: ct }); }}>
          <label className="text-sm font-semibold">{t("from")}<input type="date" className="input mt-1 min-h-11 w-auto" value={cf} max={ct} onChange={(e) => setCf(e.target.value)} required /></label>
          <label className="text-sm font-semibold">{t("to")}<input type="date" className="input mt-1 min-h-11 w-auto" value={ct} min={cf} onChange={(e) => setCt(e.target.value)} required /></label>
          <button className="btn btn-primary btn-sm" disabled={pending}>{t("apply")}</button>
          <p className="muted basis-full text-xs">{t("customHint")}</p>
        </form>
      )}
      {showSource && available.physical && available.practice && (
        <nav className="segmented" aria-label={t("source")}>
          <Link href={href({ source: "physical" })} scroll={false} aria-current={source === "physical" ? "true" : undefined}>{t("sourcePhysical")}</Link>
          <Link href={href({ source: "practice" })} scroll={false} aria-current={source === "practice" ? "true" : undefined}>{t("sourcePractice")}</Link>
        </nav>
      )}
      <p className="muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1"><CalendarRange size={14} aria-hidden />{t("periodShown", { from: fmt(from), to: fmt(to) })}</span>
        <span>{latest ? t("latestData", { time: fmt(latest) }) : t("noLatest")}</span>
        <span>{t("timesIST")}</span>
      </p>
    </section>
  );
}
