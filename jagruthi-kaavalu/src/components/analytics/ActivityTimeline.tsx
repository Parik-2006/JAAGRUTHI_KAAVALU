"use client";
import Link from "next/link";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Cpu, Loader2, ShieldAlert, UserRound } from "lucide-react";
import { api } from "@/lib/client/api";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

type Item = { id: number; action: string; outcome: "ok" | "rejected"; at: string; actor: string | null; byDevice: boolean; bySystem: boolean };
type Page = { items: Item[]; next: { at: string; id: number } | null };
const FILTERS = ["all", "family", "device", "admin", "security"] as const;

/** Security and activity timeline, grouped by IST day, filterable, with keyset "load more". */
export function ActivityTimeline({ filter, first }: { filter: (typeof FILTERS)[number]; first: Page }) {
  const t = useTranslations();
  const f = useFormatter();
  const [items, setItems] = useState(first.items);
  const [next, setNext] = useState(first.next);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const more = async () => {
    if (!next) return;
    setBusy(true); setError(false);
    try {
      const p = await api<Page>(`/api/household/activity?filter=${filter}&cursor=${encodeURIComponent(`${next.at}_${next.id}`)}`);
      setItems((x) => [...x, ...p.items]); setNext(p.next);
    } catch { setError(true); } finally { setBusy(false); }
  };
  const day = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "full", timeZone: "Asia/Kolkata" });
  const groups: { day: string; items: Item[] }[] = [];
  for (const i of items) { const d = day(i.at); if (groups.at(-1)?.day !== d) groups.push({ day: d, items: [] }); groups.at(-1)!.items.push(i); }
  return (
    <div className="space-y-4">
      <nav aria-label={t("an.activityFilter")} data-tour="activity-0">
        <div className="segmented flex-wrap">
          {FILTERS.map((x) => <Link key={x} href={`?filter=${x}`} scroll={false} aria-current={filter === x ? "true" : undefined}>{t(`an.af_${x}`)}</Link>)}
        </div>
      </nav>
      <p className="muted text-sm" data-tour="activity-1">{t(`an.afHelp_${filter}`)}</p>
      {items.length === 0 ? <EmptyState inline title={t("manage.noActivity")} /> : (
        <div className="space-y-4" data-tour="activity-2">
          {groups.map((g) => (
            <section key={g.day} aria-label={g.day}>
              <h2 className="eyebrow mb-1.5">{g.day}</h2>
              <ol className="card divide-y divide-line overflow-hidden p-0">
                {g.items.map((r) => {
                  const key = `activity.${r.action.replace(/\./g, "_")}`;
                  return (
                    <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-3 text-sm">
                      {r.outcome === "rejected" && <Badge tone="danger"><ShieldAlert size={12} aria-hidden />{t("activity.rejected")}</Badge>}
                      <span className="font-semibold">{t.has(key) ? t(key) : t("activity.other")}</span>
                      <span className="muted inline-flex min-w-0 items-center gap-1">
                        {r.byDevice ? <><Cpu size={13} aria-hidden />{t("manage.device")}</> : r.bySystem ? t("an.bySystem")
                          : <><UserRound size={13} aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{r.actor ?? t("an.formerMember")}</span></>}
                      </span>
                      <time dateTime={r.at} className="muted ml-auto text-xs tabular-nums">{f.dateTime(new Date(r.at), { timeStyle: "short", timeZone: "Asia/Kolkata" })}</time>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
      {error && <p role="alert" className="notice notice-danger">{t("an.loadFailed")}</p>}
      {next && <button className="btn btn-secondary w-full sm:w-auto" onClick={more} disabled={busy}>{busy && <Loader2 size={16} className="animate-spin" aria-hidden />}{t("an.loadMore")}</button>}
      {!next && items.length > 0 && <p className="muted text-center text-xs">{t("an.endOfLog")}</p>}
    </div>
  );
}
