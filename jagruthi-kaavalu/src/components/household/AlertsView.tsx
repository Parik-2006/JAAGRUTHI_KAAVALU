"use client";
import { useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, Bell, CheckCircle2, ChevronRight, Cpu, History, Info, Loader2, ShieldCheck } from "lucide-react";
import { usePoll } from "@/hooks/usePoll";
import { api } from "@/lib/client/api";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ShutoffButton } from "@/components/ShutoffButton";
import { pastAt } from "@/lib/client/time";

type A = { id: string; type: string; severity: string; status: string; isSimulation: boolean; software: boolean; experimental?: boolean; startedAt: string; resolvedAt: string | null;
  deviceName: string; ackedByMe: boolean; ackCount: number; commandStatus: string | null };
type Data = { active: A[]; previous: A[]; hasMore?: boolean; limit?: number };
export type AlertFilter = "all" | "urgent" | "warnings" | "device" | "resolved" | "practice";
const FILTERS: AlertFilter[] = ["all", "urgent", "warnings", "device", "resolved", "practice"];

const SEV_TONE = { critical: "danger", warning: "warn", info: "info" } as const;
const SEV_ICON = { critical: AlertTriangle, warning: Bell, info: Info } as const;
const SEV_BAR = { critical: "bg-danger", warning: "bg-warn", info: "bg-info" } as const;
const ACTIONS: Record<string, string[]> = { POSSIBLE_LEAK: ["s1", "s2", "s3", "s4", "s5"] };
const DEVICE_TYPES = ["DEVICE_OFFLINE", "POWER_FAILURE", "DHT_FAILURE"];

/** Pure classification used by the filter chips (exported for tests). Practice items appear only under
 *  "Practice" and "All", never mixed into urgent/warning/device views. */
export function matchesFilter(a: Pick<A, "severity" | "status" | "isSimulation" | "type">, f: AlertFilter) {
  if (f === "all") return true;
  if (f === "practice") return a.isSimulation;
  if (a.isSimulation) return false;
  if (f === "resolved") return a.status !== "active";
  if (f === "urgent") return a.status === "active" && a.severity === "critical";
  if (f === "warnings") return a.status === "active" && a.severity === "warning" && !DEVICE_TYPES.includes(a.type);
  return DEVICE_TYPES.includes(a.type);
}

function AckButton({ id, onDone }: { id: string; onDone: () => void }) {
  const t = useTranslations();
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await api(`/api/alerts/${id}/respond`, { body: { status: "acknowledged" } }); onDone(); }
      catch { toast.error(t("p5.alerts.ackFailed")); }
      finally { setBusy(false); }
    }}>
      {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <CheckCircle2 size={16} aria-hidden />}{t("alerts.acknowledge")}
    </button>
  );
}

/** Module-level component so the 5 s poll re-renders it in place instead of remounting it. */
function AlertItem({ a, reload }: { a: A; reload: () => void }) {
  const t = useTranslations();
  const f = useFormatter();
  const active = a.status === "active";
  const when = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const sev = (a.severity in SEV_TONE ? a.severity : "info") as keyof typeof SEV_TONE;
  const Icon = SEV_ICON[sev];
  return (
    <li className={`card relative overflow-hidden p-4 pl-5 ${active && sev === "critical" && !a.isSimulation ? "border-danger/45" : ""} ${!active ? "shadow-none" : ""}`} data-alert-id={a.id}>
      <span className={`absolute inset-y-0 left-0 w-1.5 ${active ? (a.isSimulation ? "bg-info" : SEV_BAR[sev]) : "bg-line"}`} aria-hidden />
      <div className="flex items-start gap-3">
        <span className={`icon-tile ${active ? { danger: "bg-danger-soft text-danger", warn: "bg-warn-soft text-warn", info: "bg-info-soft text-info" }[SEV_TONE[sev]] : "bg-surface text-ink-2"}`}><Icon size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={SEV_TONE[sev]}>{t(`severity.${sev}`)}</Badge>
            <Badge tone={active ? "danger" : "muted"} dot>{active ? t("p5.incident.unresolved") : t("p5.incident.resolved")}</Badge>
            {a.isSimulation && <Badge tone="info">{t("p5.prov.practice")}</Badge>}
            {a.software && <Badge tone="warn">{t("p5.prov.device_test")}</Badge>}
            {a.experimental && <Badge tone="gold">{t("live.expShort")}</Badge>}
            {active && !a.ackedByMe && <Badge tone="gold" dot>{t("p5.alerts.notSeen")}</Badge>}
          </div>
          <h3 className="mt-1.5 text-lg font-bold leading-snug">{a.experimental ? t("live.expTitle") : t(`alertType.${a.type as "POSSIBLE_LEAK"}`)}</h3>
          <p className="muted mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm">
            <span className="inline-flex items-center gap-1"><Cpu size={14} aria-hidden />{a.deviceName}</span>
            <span aria-hidden>·</span><time dateTime={a.startedAt}>{when(a.startedAt)}</time>
          </p>
          {a.resolvedAt && <p className="muted text-sm">{t("p5.incident.ended")}: <time dateTime={a.resolvedAt}>{when(a.resolvedAt)}</time></p>}
        </div>
      </div>
      {active && ACTIONS[a.type] && (
        <ol className="mt-3 space-y-1.5 rounded-xl bg-danger-soft/60 p-3 text-sm">
          {ACTIONS[a.type]!.map((k, i) => <li key={k} className="flex gap-2"><span className="font-bold text-danger" aria-hidden>{i + 1}.</span><span>{t(`emergency.${k}`)}</span></li>)}
        </ol>
      )}
      {a.commandStatus && <p className="mt-3 text-sm"><span className="muted">{t("alerts.commandStatus")}:</span> <span className="font-semibold">{t(`commandStatus.${a.commandStatus as "QUEUED"}`)}</span></p>}
      {active && a.type === "POSSIBLE_LEAK" && <div className="mt-3"><ShutoffButton showProgress={false} /></div>}
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
        {a.ackedByMe ? <span className="flex items-center gap-1.5 text-sm font-semibold text-accent"><CheckCircle2 size={16} aria-hidden />{t("alerts.acknowledged")}</span>
          : active ? <AckButton id={a.id} onDone={reload} /> : null}
        {a.ackCount > 0 && <span className="muted text-sm">{t("alerts.acknowledgedBy", { count: a.ackCount })}</span>}
        <Link href={`/app/alerts/${a.id}`} className="link ml-auto inline-flex min-h-11 items-center gap-1 text-sm font-semibold">{t("p5.alerts.details")}<ChevronRight size={16} aria-hidden /></Link>
      </div>
    </li>
  );
}

export function AlertsView({ initial }: { initial: Data }) {
  const t = useTranslations();
  const f = useFormatter();
  const now = useNow({ updateInterval: 10_000 });
  const [limit, setLimit] = useState(initial.limit ?? 40);
  const [filter, setFilter] = useState<AlertFilter>("all");
  const { data, reload, lastOk } = usePoll<Data>(`/api/household/alerts?limit=${limit}`, 5000, initial);
  const d = data ?? initial;
  const active = d.active.filter((a) => matchesFilter(a, filter));
  const previous = d.previous.filter((a) => matchesFilter(a, filter));
  // genuine first, practice last, within active
  active.sort((x, y) => Number(x.isSimulation) - Number(y.isSimulation));
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div role="group" aria-label={t("p5.alerts.filterLabel")} className="flex flex-wrap gap-1.5" data-tour="alerts-0">
          {FILTERS.map((k) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
              className={`btn btn-sm min-h-11 rounded-full ${filter === k ? "btn-primary" : "btn-secondary"}`}>{t(`p5.alerts.filters.${k}`)}</button>
          ))}
        </div>
        <p className="muted flex flex-wrap items-center gap-x-2 text-xs" aria-live="polite">
          <span>{t("p5.alerts.inAppAlways")}</span>
          {lastOk && <span>{t("p5.alerts.updated", { time: f.relativeTime(pastAt(lastOk, now), now) })}</span>}
        </p>
      </div>
      <section aria-labelledby="act-h" data-tour="alerts-1">
        <div className="mb-3 flex items-center gap-2">
          <h2 id="act-h" className="section-title">{t("alerts.active")}</h2>
          {active.length > 0 && <Badge tone="danger">{active.length}</Badge>}
        </div>
        {active.length ? <ul className="space-y-3">{active.map((a) => <AlertItem key={a.id} a={a} reload={reload} />)}</ul>
          : <EmptyState inline icon={<ShieldCheck size={20} aria-hidden />} title={filter === "all" ? t("alerts.none") : t("p5.alerts.emptyFilter")} body={filter === "all" ? t("alerts.noneBody") : undefined} />}
        {active.length > 0 && <p className="muted mt-2 text-sm" data-tour="alerts-2">{t("p5.alerts.seenVsEnded")}</p>}
      </section>
      <section aria-labelledby="prev-h" data-tour="alerts-3">
        <h2 id="prev-h" className="section-title mb-3">{t("alerts.previous")}</h2>
        {previous.length ? <ul className="space-y-3">{previous.map((a) => <AlertItem key={a.id} a={a} reload={reload} />)}</ul>
          : <EmptyState inline title={filter === "all" ? t("alerts.nonePrevious") : t("p5.alerts.emptyFilter")} action={<Link href="/app/history" className="btn btn-secondary btn-sm"><History size={16} aria-hidden />{t("nav.history")}</Link>} />}
        {d.hasMore && <button type="button" className="btn btn-secondary mt-3 w-full" onClick={() => setLimit((l) => Math.min(200, l + 40))}>{t("p5.alerts.loadMore")}</button>}
      </section>
    </div>
  );
}
