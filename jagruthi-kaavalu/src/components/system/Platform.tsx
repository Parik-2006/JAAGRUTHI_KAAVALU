import Link from "next/link";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { AlertTriangle, ArrowRight, Info, ShieldAlert } from "lucide-react";
import { Tour } from "@/components/Tour";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import type { PlatformInsight } from "@/lib/domain/platform";

/* Server-rendered building blocks of the platform console. Every status is carried by text (and
 * an icon), never by colour alone. */

export function PageHead({ title, intro, tourKey, tourDone, actions }: { title: string; intro?: string; tourKey?: string; tourDone?: boolean; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start gap-3">
      <div className="min-w-0 flex-1 basis-64">
        <h1 className="text-2xl font-bold sm:text-[1.75rem] [overflow-wrap:anywhere]">{title}</h1>
        {intro && <p className="muted mt-1 max-w-3xl text-sm">{intro}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}{tourKey && <Tour tourKey={tourKey} completed={!!tourDone} />}</div>
    </div>
  );
}

export function Section({ id, title, explain, children, tour, className = "" }: { id?: string; title: string; explain?: string; children: ReactNode; tour?: string; className?: string }) {
  return (
    <section id={id} className={`card min-w-0 scroll-mt-28 p-4 sm:p-5 ${className}`} data-tour={tour} aria-labelledby={id ? `${id}-h` : undefined}>
      <h2 id={id ? `${id}-h` : undefined} className="text-lg font-bold [overflow-wrap:anywhere]">{title}</h2>
      {explain && <p className="muted mt-1 text-sm">{explain}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone, href, def }: { label: string; value: ReactNode; hint?: string; tone?: "warn" | "danger" | "ok"; href?: string; def?: string }) {
  const body = (
    <>
      <p className="muted text-sm [overflow-wrap:anywhere]">{label}</p>
      <p className={`mt-1 text-xl font-bold tabular-nums [overflow-wrap:anywhere] sm:text-2xl ${tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : ""}`}>{value}</p>
      {hint && <p className="muted mt-0.5 text-xs [overflow-wrap:anywhere]">{hint}</p>}
      {def && <p className="mt-1 text-xs text-ink-2 [overflow-wrap:anywhere]">{def}</p>}
    </>
  );
  const cls = `card min-w-0 p-3 sm:p-4 ${tone === "danger" ? "border-danger/50" : tone === "warn" ? "border-warn/50" : ""}`;
  return href ? <Link href={href} className={`${cls} card-link block`}>{body}</Link> : <div className={cls}>{body}</div>;
}

export async function Unavailable({ compact = false }: { compact?: boolean }) {
  const t = await getTranslations("plat");
  return (
    <div role="status" className={`flex items-start gap-3 rounded-card border border-dashed border-line bg-bg-2/70 ${compact ? "p-3" : "p-4"}`}>
      <AlertTriangle size={18} aria-hidden className="mt-0.5 shrink-0 text-warn" />
      <div><p className="font-semibold">{t("unavailable")}</p><p className="muted text-sm">{t("unavailableBody")}</p></div>
    </div>
  );
}

const SEV: Record<string, { tone: BadgeTone; Icon: typeof Info }> = { critical: { tone: "danger", Icon: ShieldAlert }, warning: { tone: "warn", Icon: AlertTriangle }, info: { tone: "info", Icon: Info } };

export async function InsightList({ insights }: { insights: PlatformInsight[] }) {
  const t = await getTranslations("plat");
  if (!insights.length) return <p className="rounded-card bg-accent-soft p-3 text-sm text-accent-strong">{t("overview.noInsights")}</p>;
  return (
    <ul className="space-y-2.5">
      {insights.map((i) => {
        const s = SEV[i.severity]!;
        // numbers stay numeric so ICU plurals and locale digits apply
        const metric = i.metric;
        return (
          <li key={i.id} className="rounded-card border border-line bg-bg-2 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={s.tone}><s.Icon size={13} aria-hidden />{t(`sev.${i.severity}`)}</Badge>
              <span className="muted text-xs">{t(`win.${i.window}`)}</span>
            </div>
            <p className="mt-1.5 font-semibold [overflow-wrap:anywhere]">{t(`insight.${i.id}.t`, { metric })}</p>
            <p className="muted text-sm [overflow-wrap:anywhere]">{t(`insight.${i.id}.d`, { metric })}</p>
            <Link href={i.href} className="btn btn-ghost btn-sm -ml-2 mt-1 min-h-11">{t(`insight.${i.id}.a`)}<ArrowRight size={16} aria-hidden /></Link>
          </li>
        );
      })}
    </ul>
  );
}

/** 24 h / 7 d / 30 d links that keep the other query parameters. */
export async function PeriodLinks({ path, current, params = {} }: { path: string; current: string; params?: Record<string, string> }) {
  const t = await getTranslations("plat");
  const href = (r: string) => `${path}?${new URLSearchParams({ ...params, range: r }).toString()}`;
  return (
    <nav className="segmented w-full max-w-md" aria-label={t("period")} data-tour="plat_analytics-0">
      {(["24h", "7d", "30d"] as const).map((r) => <Link key={r} href={href(r)} aria-current={current === r ? "page" : undefined}>{t(`p${r}`)}</Link>)}
    </nav>
  );
}

export async function Pager({ path, params, page, total, size }: { path: string; params: Record<string, string>; page: number; total: number; size: number }) {
  const t = await getTranslations("plat");
  const pages = Math.max(1, Math.ceil(total / size));
  const href = (p: number) => `${path}?${new URLSearchParams({ ...params, page: String(p) }).toString()}`;
  return (
    <nav className="mt-3 flex flex-wrap items-center gap-2" aria-label={t("pageOf", { page, pages })}>
      <span className="muted text-sm">{t("results", { n: total })} · {t("pageOf", { page, pages })}</span>
      <span className="ml-auto flex gap-2">
        {page > 1 ? <Link className="btn btn-secondary btn-sm min-h-11" href={href(page - 1)}>{t("prev")}</Link> : <span className="btn btn-secondary btn-sm min-h-11 opacity-50" aria-disabled="true">{t("prev")}</span>}
        {page < pages ? <Link className="btn btn-secondary btn-sm min-h-11" href={href(page + 1)}>{t("next")}</Link> : <span className="btn btn-secondary btn-sm min-h-11 opacity-50" aria-disabled="true">{t("next")}</span>}
      </span>
    </nav>
  );
}

/** A labelled native select for GET filter forms (works without JavaScript). */
export function Select({ name, label, value, options }: { name: string; label: string; value: string; options: [string, string][] }) {
  return (
    <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm font-medium">
      <span>{label}</span>
      <select name={name} defaultValue={value} className="input">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0 border-b border-line/70 pb-2">
          <dt className="muted [overflow-wrap:anywhere]">{k}</dt><dd className="font-medium [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
