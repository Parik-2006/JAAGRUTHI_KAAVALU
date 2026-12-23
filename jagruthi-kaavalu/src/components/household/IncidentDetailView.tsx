"use client";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle, ArrowLeft, Bell, BellRing, CheckCircle2, ChevronDown, DoorOpen, HandHelping, Power, ShieldCheck, Users, WifiOff, Wifi, XCircle } from "lucide-react";
import { usePoll } from "@/hooks/usePoll";
import { Badge } from "@/components/ui/Badge";
import { ResponseButtons } from "./ResponseButtons";
import type { TimelineEvent } from "@/lib/server/services/incidents";

type Detail = {
  incident: { id: string; type: string; severity: string; status: string; isSimulation: boolean; software: boolean; experimental?: boolean; startedAt: string; resolvedAt: string | null; deviceName: string; deviceKind: "physical" | "virtual" };
  timeline: TimelineEvent[];
  family: { name: string; me: boolean; status: "none" | "acknowledged" | "outside" | "needs_assistance" }[];
  firstAckAt: string | null;
  notificationScope: "mine" | "household";
};

const EV_ICON: Record<TimelineEvent["kind"], typeof Bell> = {
  started: AlertTriangle, resolved: ShieldCheck, device_lost: WifiOff, device_back: Wifi, notified_in_app: Bell, push: BellRing,
  acknowledged: CheckCircle2, response: Users, command_requested: Power, command_delivered: Power, command_reported: Power,
  command_failed: XCircle, command_expired: XCircle, command_unconfirmed: XCircle,
};
const FAM_ICON = { none: Users, acknowledged: CheckCircle2, outside: DoorOpen, needs_assistance: HandHelping } as const;

/** Incident detail: refreshed every 10 s while open. Shows only stored records; the timeline never
 *  fills gaps or invents times. */
export function IncidentDetailView({ initial }: { initial: Detail }) {
  const t = useTranslations();
  const f = useFormatter();
  const { data, reload } = usePoll<Detail>(`/api/alerts/${initial.incident.id}`, 10_000, initial);
  const d = data ?? initial;
  const i = d.incident;
  const active = i.status === "active";
  const me = d.family.find((m) => m.me);
  const when = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "medium" });
  const who = (w: string | null | undefined) => (w === "" || w == null ? t("p5.incident.someone") : w);
  const label = (e: TimelineEvent) => {
    switch (e.kind) {
      case "started": return t("p5.incident.ev.started", { type: t(`alertType.${i.type as "POSSIBLE_LEAK"}`) });
      case "notified_in_app": return t("p5.incident.ev.notified_in_app", { count: e.count ?? 0 });
      case "push": return t("p5.incident.ev.push", { status: t(`p5.incident.push.${(e.status ?? "skipped") as "sent"}`), count: e.count ?? 0 });
      case "acknowledged": return t("p5.incident.ev.acknowledged", { who: who(e.who) });
      case "response": return t("p5.incident.ev.response", { who: who(e.who), status: t(`p5.resp.${(e.status ?? "none") as "outside"}`) });
      case "command_requested": return t("p5.incident.ev.command_requested", { who: who(e.who) });
      default: return t(`p5.incident.ev.${e.kind}`);
    }
  };
  return (
    <div className="space-y-5">
      <Link href="/app/alerts" className="link inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold"><ArrowLeft size={16} aria-hidden />{t("p5.incident.back")}</Link>
      <header className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          <Badge tone={i.severity === "critical" ? "danger" : i.severity === "warning" ? "warn" : "info"}>{t(`severity.${i.severity as "critical"}`)}</Badge>
          <Badge tone={active ? "danger" : "muted"} dot>{active ? t("p5.incident.unresolved") : t("p5.incident.resolved")}</Badge>
          <Badge tone={i.isSimulation ? "info" : i.software ? "warn" : "ok"}>{t(`p5.prov.${i.isSimulation ? "practice" : i.software ? "device_test" : "physical"}`)}</Badge>
          {i.experimental && <Badge tone="gold">{t("live.expShort")}</Badge>}
        </div>
        <h1 className="text-2xl font-bold leading-tight">{i.experimental ? t("live.expTitle") : t(`alertType.${i.type as "POSSIBLE_LEAK"}`)}</h1>
        {i.experimental && <p className="muted text-sm">{t("live.expBody")}</p>}
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="muted">{t("p5.incident.started")}</dt><dd className="font-semibold">{when(i.startedAt)}</dd></div>
          {i.resolvedAt && <div><dt className="muted">{t("p5.incident.ended")}</dt><dd className="font-semibold">{when(i.resolvedAt)}</dd></div>}
          <div><dt className="muted">{t("p5.incident.device")}</dt><dd className="font-semibold">{i.deviceName}</dd></div>
          <div><dt className="muted">{t("p5.incident.firstAck")}</dt><dd className="font-semibold">{d.firstAckAt ? when(d.firstAckAt) : t("p5.incident.noneAck")}</dd></div>
        </dl>
      </header>

      {active && i.type === "POSSIBLE_LEAK" && (
        <section className="card border-danger/30 p-4" aria-labelledby="inc-resp">
          <h2 id="inc-resp" className="font-bold">{t("p5.em.respondTitle")}</h2>
          <p className="muted mb-3 text-sm">{t("p5.em.respondHint")}</p>
          <ResponseButtons alertId={i.id} ackedByMe={!!me && me.status !== "none"} myResponse={me && (me.status === "outside" || me.status === "needs_assistance") ? me.status : null} onDone={reload} practice={i.isSimulation} />
          <p className="muted mt-2 text-xs">{t("p5.em.ackMeaning")}</p>
        </section>
      )}
      {active && i.type !== "POSSIBLE_LEAK" && (
        <section className="card p-4"><ResponseButtons alertId={i.id} ackedByMe={!!me && me.status !== "none"} myResponse={null} onDone={reload} /></section>
      )}

      <section className="card p-4" aria-labelledby="inc-fam" data-testid="family-list">
        <h2 id="inc-fam" className="section-title mb-2">{t("p5.incident.family")}</h2>
        <ul className="divide-y divide-line">
          {d.family.map((m, k) => {
            const Icon = FAM_ICON[m.status];
            return (
              <li key={k} className="flex items-center gap-3 py-2.5">
                <Icon size={18} className={m.status === "needs_assistance" ? "text-danger" : m.status === "none" ? "text-ink-2" : "text-accent"} aria-hidden />
                <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{m.name} {m.me && <span className="muted font-normal">{t("p5.incident.you")}</span>}</span>
                <span className="text-sm">{t(`p5.resp.${m.status}`)}</span>
              </li>
            );
          })}
        </ul>
        <p className="muted mt-2 text-xs">{t("p5.incident.familyNote")}</p>
      </section>

      <section aria-labelledby="inc-tl">
        <h2 id="inc-tl" className="section-title mb-1">{t("p5.incident.timeline")}</h2>
        <p className="muted mb-3 text-sm">{t("p5.incident.timelineNote")} {d.notificationScope === "mine" ? t("p5.incident.scopeMine") : t("p5.incident.scopeHousehold")}</p>
        <ol className="card divide-y divide-line p-0" data-testid="incident-timeline">
          {d.timeline.map((e, k) => {
            const Icon = EV_ICON[e.kind];
            const bad = e.kind === "started" || e.kind.startsWith("command_f") || e.kind === "command_expired" || e.kind === "command_unconfirmed" || e.kind === "device_lost";
            return (
              <li key={k} className="flex items-start gap-3 px-4 py-3" data-ev={e.kind}>
                <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${bad ? "bg-danger-soft text-danger" : "bg-surface text-ink-2"}`}><Icon size={16} aria-hidden /></span>
                <div className="min-w-0 flex-1"><p className="font-semibold leading-snug">{label(e)}</p>
                  <p className="muted text-sm"><time dateTime={e.at}>{when(e.at)}</time></p></div>
              </li>
            );
          })}
        </ol>
      </section>

      <details className="card group p-0">
        <summary className="flex min-h-12 cursor-pointer items-center gap-2 px-4 font-semibold">{t("p5.incident.technical")}<ChevronDown size={18} className="chevron ml-auto" aria-hidden /></summary>
        <dl className="grid gap-2 px-4 pb-4 text-sm">
          <div><dt className="muted">{t("p5.incident.deviceKind")}</dt><dd>{i.deviceKind === "virtual" ? t("common.virtual") : t("home.physicalDevice")}</dd></div>
          <div><dt className="muted">{t("p5.incident.incidentId")}</dt><dd className="font-mono text-xs [overflow-wrap:anywhere]">{i.id}</dd></div>
        </dl>
      </details>
    </div>
  );
}
