import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Bell, CalendarRange, CheckCircle2, ChevronRight, Info, Power, ShieldCheck, Users } from "lucide-react";
import { requirePageUser } from "@/lib/server/auth";
import { householdStatus, timeline, tutorialState, type TimelineCategory, type TimelineSource } from "@/lib/server/queries";
import { activitySummary } from "@/lib/server/services/incidents";
import { PageHeader } from "@/components/PageHeader";
import { Tour } from "@/components/Tour";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";

const RANGES = { today: 1, week: 7, month: 30 } as const;
const CATS: TimelineCategory[] = ["all", "leak", "device", "sensor"];
const SRCS: TimelineSource[] = ["all", "real", "practice"];
const ICONS = { alert: Bell, alert_resolved: ShieldCheck, command: Power, acknowledgement: CheckCircle2, response: Users } as const;
// Marker colours carry no meaning on their own: every event is also described in words.
const MARK = { alert: "bg-danger-soft text-danger", alert_resolved: "bg-accent-soft text-accent", command: "bg-warn-soft text-warn", acknowledgement: "bg-info-soft text-info", response: "bg-info-soft text-info" } as const;

/** History (Phase 5): a recorded-counts summary of the last 7 days, filters by range, category and
 *  source (real device / practice), and links from each event to its incident timeline. */
export default async function HistoryPage({ searchParams }: { searchParams: Promise<{ range?: string; cat?: string; src?: string }> }) {
  const user = (await requirePageUser());
  const sp = await searchParams;
  const range = (sp.range && sp.range in RANGES ? sp.range : "week") as keyof typeof RANGES;
  const cat = (CATS.includes(sp.cat as TimelineCategory) ? sp.cat : "all") as TimelineCategory;
  const src = (SRCS.includes(sp.src as TimelineSource) ? sp.src : "all") as TimelineSource;
  const [items, done, t, f, sum, status] = await Promise.all([
    timeline(user as never, RANGES[range], { category: cat, source: src }), tutorialState(user.id), getTranslations(), getFormatter(),
    activitySummary(user as never), householdStatus(user as never),
  ]);
  const href = (o: { range?: string; cat?: string; src?: string }) => {
    const q = new URLSearchParams({ range, cat, src, ...o });
    for (const [k, v] of [...q]) if ((k === "cat" || k === "src") && v === "all") q.delete(k);
    return `/app/history?${q}`;
  };
  const groups = new Map<string, typeof items>();
  for (const i of items) {
    const day = f.dateTime(new Date(i.at), { dateStyle: "full" });
    groups.set(day, [...(groups.get(day) ?? []), i]);
  }
  const label = (i: (typeof items)[number]) => {
    if (i.kind === "response") return t("history.kind.response", { status: t(`p5.resp.${i.code as "outside"}`) });
    const type = i.kind === "command" ? "" : i.experimental ? t("live.expTitle") : t(`alertType.${i.code as "POSSIBLE_LEAK"}`);
    return t(`history.kind.${i.kind as "alert"}`, { type, status: i.kind === "command" ? t(`commandStatus.${i.code as "QUEUED"}`) : "" });
  };
  const lastContact = status.device?.lastSeenAt;
  return (
    <>
      <PageHeader title={t("history.title")} tour={<Tour tourKey="history" completed={done.includes("history")} />} />

      <section className="card mb-5 p-4 sm:p-5" aria-labelledby="sum-h" data-tour="history-0" data-testid="activity-summary">
        <h2 id="sum-h" className="section-title mb-2">{t("p5.history.summaryTitle")}</h2>
        <ul className="space-y-1.5 text-sm">
          <li><span className="font-semibold">{t("p5.history.incidents", { count: sum.incidents })}</span>
            {sum.practiceIncidents > 0 && <span className="muted"> ({t("p5.history.practiceIncidents", { count: sum.practiceIncidents })})</span>}</li>
          <li>{t("p5.history.interruptions", { count: sum.interruptions })}</li>
          <li>{sum.unseenActive > 0 ? <Link href="/app/alerts" className="link font-semibold">{t("p5.history.unseen", { count: sum.unseenActive })}</Link> : t("p5.history.unseen", { count: 0 })}</li>
          <li>{lastContact ? t("p5.history.lastContact", { time: f.relativeTime(new Date(lastContact)) }) : t("p5.history.noContact")}</li>
          <li>{sum.myPracticeCompletions > 0 ? t("p5.history.lastPractice", { count: sum.myPracticeCompletions }) : t("p5.history.noPractice")}</li>
        </ul>
        <p className="muted mt-3 flex items-start gap-1.5 text-xs"><Info size={13} className="mt-0.5 shrink-0" aria-hidden />{t("p5.history.summaryNote")}</p>
      </section>

      <div className="mb-3 space-y-2" data-tour="history-1">
        <nav aria-label={t("analytics.range")} className="segmented">
          {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => (
            <Link key={k} href={href({ range: k })} aria-current={k === range ? "true" : undefined} scroll={false}>{t(`history.${k}`)}</Link>
          ))}
        </nav>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("p5.history.filters")}>
          {CATS.map((c) => <Link key={c} href={href({ cat: c })} scroll={false} aria-current={c === cat ? "true" : undefined}
            className={`btn btn-sm min-h-11 rounded-full ${c === cat ? "btn-primary" : "btn-secondary"}`}>{t(`p5.history.category.${c}`)}</Link>)}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("p5.history.filters")}>
          {SRCS.map((c) => <Link key={c} href={href({ src: c })} scroll={false} aria-current={c === src ? "true" : undefined}
            className={`btn btn-sm min-h-11 rounded-full ${c === src ? "btn-primary" : "btn-secondary"}`}>{t(`p5.history.source.${c}`)}</Link>)}
        </div>
      </div>
      <p className="muted mb-5 flex items-center gap-1.5 text-sm" aria-live="polite"><CalendarRange size={16} aria-hidden />{t("history.count", { count: items.length })}</p>
      <div data-tour="history-2">
        {items.length === 0 ? <EmptyState inline icon={<CalendarRange size={20} aria-hidden />} title={t("history.empty")} body={t("history.emptyBody")}
          action={range !== "month" ? <Link href={href({ range: "month" })} scroll={false} className="btn btn-secondary btn-sm">{t("history.month")}</Link> : undefined} /> : [...groups].map(([day, list]) => (
          <section key={day} className="fade-up mb-6" aria-label={day}>
            <h2 className="eyebrow sticky top-[calc(var(--header-h)+var(--safe-top))] z-10 -mx-1 mb-2 bg-bg/95 px-1 py-1.5 backdrop-blur">{day}</h2>
            <ol className="card divide-y divide-line overflow-hidden p-0">
              {list.map((i, idx) => {
                const kind = (i.kind in ICONS ? i.kind : "alert") as keyof typeof ICONS;
                const Icon = ICONS[kind];
                const body = (
                  <>
                    <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${MARK[kind]}`}><Icon size={17} aria-hidden /></span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold leading-snug">{label(i)}</p>
                      <p className="muted mt-0.5 flex flex-wrap items-center gap-2 text-sm">
                        <time dateTime={i.at}>{f.dateTime(new Date(i.at), { timeStyle: "short" })}</time>
                        {i.isSimulation && <Badge tone="info">{t("p5.prov.practice")}</Badge>}
                      </p>
                    </div>
                    {i.alertId && <ChevronRight size={18} className="mt-2 shrink-0 text-ink-2" aria-hidden />}
                  </>
                );
                return (
                  <li key={idx}>
                    {i.alertId ? <Link href={`/app/alerts/${i.alertId}`} className="flex items-start gap-3 px-4 py-3 hover:bg-surface/60">{body}</Link>
                      : <div className="flex items-start gap-3 px-4 py-3">{body}</div>}
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </>
  );
}
