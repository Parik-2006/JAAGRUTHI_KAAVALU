"use client";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { AlertTriangle, Bell, BellOff, BookOpenCheck, ChevronRight, ClipboardCheck, Cpu, Droplets, FlaskConical, Flame, Gauge, LifeBuoy, ListChecks,
  LogIn, Phone, PlayCircle, Plug, RefreshCw, Smartphone, Thermometer, Users, Wifi, WifiOff } from "lucide-react";
import { useStatus } from "@/components/StatusProvider";
import { StatusHero } from "./StatusHero";
import { ShutoffButton } from "@/components/ShutoffButton";
import { Badge } from "@/components/ui/Badge";
import { deriveValveView } from "@/lib/domain/valve";
import { recommend } from "@/lib/domain/recommendations";
import { checklistProgress } from "@/lib/domain/preparedness";
import { useBrowserPush, useReadiness } from "@/hooks/useReadiness";
import { pastAt } from "@/lib/client/time";

const SEV_TONE = { critical: "danger", warning: "warn", info: "info" } as const;

function Row({ icon, label, value, meta, tone = "ink" }: { icon: ReactNode; label: string; value: ReactNode; meta?: ReactNode; tone?: "ink" | "warn" | "muted" }) {
  return (
    // A <dl> row may contain only <dt>/<dd> (axe definition-list): the decorative icon lives inside the <dt>.
    <div className="relative min-h-14 py-2.5 pl-12">
      <dt className="muted text-xs">
        <span aria-hidden className={`icon-tile absolute left-0 top-2.5 h-9 w-9 rounded-[11px] ${tone === "warn" ? "bg-warn-soft text-warn" : tone === "muted" ? "bg-surface text-ink-2" : ""}`}>{icon}</span>
        {label}
      </dt>
      <dd className={`font-semibold leading-snug ${tone === "muted" ? "text-ink-2" : ""}`}>{value}</dd>
      {meta && <dd className="muted mt-0.5 text-xs leading-relaxed">{meta}</dd>}
    </div>
  );
}

/** Household home (Phase 5). Order: who/where → headline status → emergency actions (always present,
 *  also while loading) → device overview with separate freshness facts → latest important incident →
 *  household readiness → suggested next steps. Renders only values the backend recorded. */
export function HomeView({ tour, isAdmin }: { tour: ReactNode; isAdmin: boolean }) {
  const t = useTranslations();
  const f = useFormatter();
  const now = useNow({ updateInterval: 10_000 });
  const { status, evaluation, lastOk, connection } = useStatus();
  const { data: readiness } = useReadiness();
  const { state: push } = useBrowserPush();
  const ago = (iso: string | number | null | undefined) => (iso ? f.relativeTime(pastAt(iso, now), now) : t("common.never"));

  // Emergency actions never wait for data: help and steps work while loading or disconnected.
  const emergency = (
    <section className="card border-danger/25 p-4" aria-labelledby="em-h" data-tour="home-2">
      <h2 id="em-h" className="mb-1 text-sm font-semibold text-danger">{t("p5.home.emergencyActions")}</h2>
      <p className="mb-3 flex items-start gap-1.5 text-sm font-semibold text-ink"><AlertTriangle size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden />{t("p5.home.leaveFirst")}</p>
      {status ? <ShutoffButton /> : null}
      <p id="shutoff-hint" className="muted mt-2 text-center text-sm">{t("home.shutOffHint")}</p>
      <div className="mt-3 grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
        <a href="tel:1906" className="btn btn-secondary btn-sm border-danger/30 text-danger"><Phone size={16} aria-hidden />{t("help.call", { number: "1906" })}</a>
        <Link href="/app/help#leak-h" className="btn btn-secondary btn-sm"><BookOpenCheck size={16} aria-hidden />{t("emergency.steps")}</Link>
      </div>
      <p className="muted mt-1.5 text-center text-xs" data-call-note>{t("p5.em.callNote")}</p>
    </section>
  );

  if (!status || !evaluation) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="skeleton h-12 w-2/3" />
        {evaluation && evaluation.application !== "online" ? <StatusHero state={evaluation.hero} /> : <div className="skeleton h-56" />}
        {emergency}
      </div>
    );
  }
  const e = evaluation;
  const d = status.device;
  const virtual = d?.kind === "virtual";
  const valve = deriveValveView(d);
  const gasValue = valve.kind === "no_device" ? t("common.notAvailable") : valve.kind === "no_report" ? t("gas.noReport")
    : valve.kind === "not_installed" ? t("gas.notInstalled") : t(`gas.${valve.value}`);
  const a = status.latestAlert;
  const progress = readiness ? checklistProgress(readiness.myProgress) : null;
  const practised = readiness ? readiness.myProgress.some((k) => k.startsWith("practice.")) : null;
  const recs = recommend({
    evaluation: e, isAdmin,
    push: push && readiness ? { serverConfigured: readiness.pushConfigured, browserSupported: push.supported, permission: push.permission, subscribedHere: !!push.endpoint } : null,
    readiness: readiness ? { members: readiness.members, membersWithPush: readiness.membersWithPush, offlineAlerts7d: readiness.offlineAlerts7d } : null,
    checklist: progress, practisedByMe: practised,
  });
  const appProblem = e.application !== "online";

  const heroAction =
    e.hero === "session_expired" ? <Link href="/auth/login" className="btn btn-primary w-full sm:w-auto"><LogIn size={18} aria-hidden />{t("auth.login")}</Link>
    : e.hero === "access_revoked" ? <Link href="/onboarding" className="btn btn-secondary w-full sm:w-auto">{t("common.continue")}</Link>
    : appProblem ? <Link href="/offline" className="btn btn-secondary w-full sm:w-auto"><LifeBuoy size={18} aria-hidden />{t("p5.help.offlineOpen")}</Link>
    : e.hero === "no_device" && isAdmin ? <Link href="/app/manage/device" className="btn btn-primary w-full sm:w-auto"><Plug size={18} aria-hidden />{t("home.noDeviceCta")}</Link>
    : virtual && !status.simulation ? <Link href="/app/practice" className="btn btn-secondary w-full sm:w-auto"><PlayCircle size={18} aria-hidden />{t("home.startPractice")}</Link>
    : ["offline", "sensor_fault", "possible_leak", "isolation_unverified"].includes(e.hero) ? <Link href="/app/help" className="btn btn-secondary w-full sm:w-auto"><LifeBuoy size={18} aria-hidden />{t("nav.help")}</Link>
    : null;
  const heroNote = e.genuineUrgent && appProblem ? t("p5.home.stillRecorded") : null;

  return (
    <div className="stagger space-y-4 lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-start lg:gap-5 lg:space-y-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 lg:col-span-2" data-tour="home-0">
        <h1 className="min-w-0 text-2xl font-bold leading-tight [overflow-wrap:anywhere]">{status.householdName}</h1>
        {virtual && <Badge tone="info" dot>{t("home.virtualBadge")}</Badge>}
        <div className="ml-auto">{tour}</div>
      </div>

      <div className="space-y-4">
        <StatusHero state={e.hero} provenance={e.provenance} note={heroNote} experimental={!!status.activeLeak?.experimental}
          updated={!appProblem && d?.lastSeenAt ? ago(d.lastSeenAt) : null} action={heroAction} />
        {emergency}
      </div>

      <div className="space-y-4">
        {/* Device overview: four different facts, never merged into one "last updated" */}
        <section className="card p-4" aria-labelledby="dev-h" data-tour="home-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="dev-h" className="section-title">{t("p5.home.deviceOverview")}</h2>
            {appProblem && <Badge tone="warn">{t("p5.home.notLive")}</Badge>}
          </div>
          <dl className="divide-y divide-line">
            <Row icon={!d ? <Cpu size={18} aria-hidden /> : d.online ? <Wifi size={18} aria-hidden /> : <WifiOff size={18} aria-hidden />}
              tone={!d ? "muted" : d.online && !appProblem ? "ink" : "warn"} label={t("home.deviceConnection")}
              value={d ? (d.online ? t("home.online") : t("home.offline")) : t("common.notAvailable")}
              meta={d && <span className="inline-flex items-center gap-1">{virtual ? <FlaskConical size={12} aria-hidden /> : <Cpu size={12} aria-hidden />}{virtual ? t("common.virtual") : t("home.physicalDevice")}</span>} />
            {d && <Row icon={<RefreshCw size={18} aria-hidden />} label={t("p5.home.lastContact")} value={ago(d.lastSeenAt)} />}
            {d && <Row icon={<Gauge size={18} aria-hidden />} tone={d.lastValidGasAt ? "ink" : "warn"} label={t("p5.home.lastValidGas")}
              value={d.lastValidGasAt ? ago(d.lastValidGasAt) : t("p5.home.noValidGas")} />}
            <Row icon={<Smartphone size={18} aria-hidden />} tone={appProblem ? "warn" : "ink"} label={t("p5.home.lastRefresh")}
              value={lastOk ? ago(lastOk) : t("common.never")} meta={connection !== "online" ? t(`status.${connection}.title`) : null} />
            {d && <Row icon={<Flame size={18} aria-hidden />} tone={valve.kind === "reported" ? "ink" : "muted"} label={t("p5.home.valveReport")} value={gasValue}
              meta={<>{valve.kind === "no_report" && t("gas.noReportBody")}
                {(valve.kind === "reported" || valve.kind === "stale") && valve.simulated && <>{t("gas.simulated")} </>}
                {valve.kind === "stale" && <>{t("gas.stale")} · {ago(d.lastSeenAt)}</>}</>} />}
          </dl>
          <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
            <p className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2.5"><Thermometer size={18} className="shrink-0 text-ink-2" aria-hidden /><span className="min-w-0"><span className="muted block text-xs">{t("home.temperature")}</span>
              <span className="font-semibold">{status.temperature === null ? "--" : `${f.number(status.temperature, { maximumFractionDigits: 1 })} °C`}</span></span></p>
            <p className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2.5"><Droplets size={18} className="shrink-0 text-ink-2" aria-hidden /><span className="min-w-0"><span className="muted block text-xs">{t("home.humidity")}</span>
              <span className="font-semibold">{status.humidity === null ? "--" : `${f.number(status.humidity, { maximumFractionDigits: 1 })} %`}</span></span></p>
          </div>
          <p className="muted mt-2 text-xs">{t("p5.home.freshnessNote")}</p>
        </section>

        {/* Latest important incident */}
        <section aria-labelledby="latest-h">
          <h2 id="latest-h" className="sr-only">{t("p5.home.latestIncident")}</h2>
          {a ? (
            <Link href={`/app/alerts/${a.id}`} className="card card-link flex items-center gap-3 p-4">
              <span className={`icon-tile ${a.status === "active" ? "bg-danger-soft text-danger" : "bg-surface text-ink-2"}`}><Bell size={20} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="eyebrow block">{t("p5.home.latestIncident")}</span>
                <span className="block font-bold leading-snug">{a.experimental ? t("live.expTitle") : t(`alertType.${a.type as "POSSIBLE_LEAK"}`)}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge tone={SEV_TONE[a.severity as keyof typeof SEV_TONE] ?? "muted"}>{t(`severity.${a.severity as "critical"}`)}</Badge>
                  <Badge tone={a.status === "active" ? "danger" : "muted"} dot>{a.status === "active" ? t("p5.incident.unresolved") : t("p5.incident.resolved")}</Badge>
                  {a.isSimulation && <Badge tone="info">{t("p5.prov.practice")}</Badge>}
                  <span className="muted text-xs">{ago(a.startedAt)}</span>
                </span>
              </span>
              <ChevronRight className="shrink-0 text-ink-2" size={20} aria-hidden />
            </Link>
          ) : (
            <div className="card flex items-center gap-3 p-4">
              <span className="icon-tile bg-surface text-ink-2"><BellOff size={20} aria-hidden /></span>
              <span className="min-w-0"><span className="eyebrow block">{t("p5.home.latestIncident")}</span><span className="block font-bold">{t("home.noAlerts")}</span><span className="muted block text-sm">{t("home.noAlertsBody")}</span></span>
            </div>
          )}
        </section>

        {/* Household readiness (counts; registration is not a delivery guarantee) */}
        <section className="card p-4" aria-labelledby="ready-h" data-tour="home-4">
          <h2 id="ready-h" className="section-title mb-2">{t("p5.home.readiness")}</h2>
          {!readiness ? <div className="skeleton h-16" /> : (
            <ul className="space-y-2 text-sm">
              <li className="flex items-center gap-2"><Users size={16} className="shrink-0 text-accent" aria-hidden />{t("p5.home.members", { count: readiness.members })}
                {readiness.pushConfigured && <span className="muted">· {t("p5.home.pushReady", { ready: readiness.membersWithPush, total: readiness.members })}</span>}</li>
              <li className="flex items-center gap-2"><ListChecks size={16} className="shrink-0 text-accent" aria-hidden />
                <Link href="/app/help#checklist-h" className="link">{t("p5.home.checklist", { done: progress!.done, total: progress!.total })}</Link></li>
              <li className="flex items-center gap-2"><ClipboardCheck size={16} className="shrink-0 text-accent" aria-hidden />
                <Link href="/app/practice" className="link">{practised ? t("p5.home.practiceDone") : t("p5.home.practiceNotDone")}</Link></li>
              {readiness.pushConfigured && <li className="muted text-xs">{t("p5.home.pushReadyNote")}</li>}
            </ul>
          )}
        </section>

        {recs.length > 0 && (
          <section className="card p-4" aria-labelledby="rec-h" data-tour="home-5" data-testid="recommendations">
            <h2 id="rec-h" className="section-title mb-2">{t("p5.home.nextSteps")}</h2>
            <ul className="divide-y divide-line">
              {recs.map((r) => (
                <li key={r.id} className="flex items-start gap-3 py-2.5" data-rec={r.id}>
                  <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${r.priority === "urgent" ? "bg-danger" : r.priority === "high" ? "bg-warn" : "bg-info"}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold leading-snug">{t(`p5.rec.${r.id}.t`)}</p>
                    <p className="muted text-sm">{t(`p5.rec.${r.id}.d`, r.values ?? {})}</p>
                  </div>
                  {r.href && <Link href={r.href} className="btn btn-soft btn-sm shrink-0">{t("p5.rec.go")}</Link>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <p className="muted text-center text-xs lg:col-span-2">{t("meta.prototype")}</p>
    </div>
  );
}
