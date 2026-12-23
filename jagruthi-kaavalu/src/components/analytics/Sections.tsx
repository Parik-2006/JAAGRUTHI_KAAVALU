"use client";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle, BellRing, Cpu, Info, ShieldAlert, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { ChartCard } from "@/components/charts/ChartCard";
import { availabilityChart, envCharts, gasChart, incidentChart } from "./chartModels";
import { pct, Stat, useDuration } from "./Summary";
export { InsightsList, PracticeBanner, Stat, SummaryStats, useDuration } from "./Summary";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import type { HouseholdAnalytics } from "@/lib/server/analytics/service";

type A = HouseholdAnalytics;


export function GasSection({ a }: { a: A }) {
  const t = useTranslations("an");
  const f = useFormatter();
  const s = a.sensor.summary;
  return (
    <div className="space-y-2" data-tour="analytics-2">
      <ChartCard {...gasChart(a, t)} />
      {s && (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          {(["mq6", "mq2"] as const).map((k) => (
            <div key={k} className="panel-muted p-3">
              <dt className="font-semibold">{t(k)}</dt>
              <dd className="muted">{s[k].max === null ? t("noReadings") : t("minAvgMax", { min: f.number(s[k].min!), avg: f.number(s[k].avg!), max: f.number(s[k].max!) })}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="muted flex gap-1.5 text-xs"><Info size={14} className="mt-0.5 shrink-0" aria-hidden />{t("thresholdNote")}</p>
    </div>
  );
}

export function EnvironmentSection({ a }: { a: A }) {
  const t = useTranslations("an");
  const m = envCharts(a, t);
  return (
    <div className="space-y-2" data-tour="analytics-3">
      <div className="grid gap-3 md:grid-cols-2">
        <ChartCard {...m.temperature} height={220} />
        <ChartCard {...m.humidity} height={220} />
      </div>
      <p className="muted flex gap-1.5 text-xs"><Info size={14} className="mt-0.5 shrink-0" aria-hidden />{t("envNote")}</p>
    </div>
  );
}

export function CoverageSection({ a }: { a: A }) {
  const t = useTranslations("an");
  const f = useFormatter();
  const dur = useDuration();
  if (!a.coverage || a.coverage.reason !== null) {
    return <EmptyState inline icon={<WifiOff size={20} aria-hidden />} title={t("availTitle")} body={t(`coverageReason_${a.coverage?.reason ?? "no_device"}`)} />;
  }
  const c = a.coverage;
  const fmt = (iso: string) => f.dateTime(new Date(iso), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const chart = availabilityChart(a, t);
  return (
    <div className="space-y-3" data-tour="analytics-4">
      <p className="muted text-sm" data-metric="measured-span">{t("measuredSpan", { from: fmt(c.from), to: fmt(c.to) })}</p>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <Stat label={t("monitored")} value={pct(f, c.monitoredPct)!} hint={t("monitoredHelp")} />
        <Stat label={t("connected")} value={pct(f, c.connectedPct)!} hint={t("connectedHelp")} />
        <Stat label={t("gapTotal")} value={dur(c.gapMs)} hint={t("interruptionsN", { n: c.interruptions })} />
      </div>
      {chart && c.daily.length > 1 && <ChartCard {...chart} height={220} />}
      <section className="card p-4" aria-labelledby="gaps-h">
        <h3 id="gaps-h" className="font-bold">{t("gapsTitle")}</h3>
        {c.gaps.length === 0 ? <p className="muted text-sm">{t("noGaps")}</p> : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {c.gaps.slice(0, 5).map((g, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5"><span>{fmt(g.from)} – {fmt(g.to)}</span><span className="font-semibold tabular-nums">{dur(g.ms)}</span></li>
            ))}
          </ul>
        )}
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer font-semibold text-accent">{t("howCalculated")}</summary>
          <p className="muted mt-1">{t("coverageDef", { window: dur(c.evidenceWindowMs) })}</p>
        </details>
      </section>
    </div>
  );
}

export function AlertsSection({ a }: { a: A }) {
  const t = useTranslations();
  const ta = useTranslations("an");
  const f = useFormatter();
  const dur = useDuration();
  const al = a.alerts;
  const ack = al.ack;
  return (
    <div className="space-y-3" data-tour="analytics-5">
      {a.household.activeNow > 0 && (
        <Link href="/app/alerts" className="notice notice-danger font-semibold" data-metric="active-now">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />{t("an.activeNowNotice", { n: a.household.activeNow })}
        </Link>
      )}
      {al.total === 0 ? <EmptyState inline icon={<ShieldAlert size={20} aria-hidden />} title={t("an.noAlerts")} body={t("an.noAlertsBody")} /> : (
        <>
          <ChartCard {...incidentChart(a, ta, t)} height={220} />
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Stat label={t("severity.critical")} value={f.number(al.bySeverity.critical)} />
            <Stat label={t("severity.warning")} value={f.number(al.bySeverity.warning)} />
            <Stat label={t("an.activeResolvedLabel")} value={`${f.number(al.active)} / ${f.number(al.resolved)}`} />
            <Stat label={t("an.durationMedian")} value={dur(al.duration.medianMs)} hint={t("an.sample", { n: al.duration.n })} />
          </div>
        </>
      )}
      {a.source === "physical" && (al.other.practice > 0 || al.other.testMode > 0) && <p className="muted text-sm">{t("an.otherIncidents", { practice: al.other.practice, test: al.other.testMode })}</p>}
      <section className="card p-4" aria-labelledby="ack-h" data-tour="analytics-6">
        <h3 id="ack-h" className="font-bold">{t("an.ackTitle")}</h3>
        <p className="muted text-sm">{t("an.ackExplain")}</p>
        {!ack ? <p className="mt-2 text-sm">{t("an.ackPractice")}</p> : ack.acknowledged === 0 ? <p className="mt-2 font-semibold">{t("an.noAckData")}</p> : (
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div><dt className="muted">{t("an.ackMedianLabel")}</dt><dd className="font-bold">{dur(ack.medianMs)}</dd></div>
            <div><dt className="muted">{t("an.ackMeanLabel")}</dt><dd className="font-bold">{dur(ack.meanMs)}</dd></div>
            <div><dt className="muted">{t("an.ackMaxLabel")}</dt><dd className="font-bold">{dur(ack.maxMs)}</dd></div>
            <div><dt className="muted">{t("an.ackCount")}</dt><dd className="font-bold">{t("an.ackStats", { acked: ack.acknowledged, n: ack.n })}</dd></div>
          </dl>
        )}
        {ack && ack.unacknowledged > 0 && <p className="mt-2 text-sm text-warn">{t("an.unacked", { n: ack.unacknowledged })}</p>}
      </section>
    </div>
  );
}

export function NotificationsSection({ a }: { a: A }) {
  const t = useTranslations("an");
  const f = useFormatter();
  const n = a.notifications;
  const ready = n.readiness.filter((r) => r.subscriptions > 0 && r.pushEnabled).length;
  return (
    <section className="card space-y-3 p-4" aria-labelledby="notif-h" data-tour="analytics-7">
      <h3 id="notif-h" className="flex items-center gap-2 font-bold"><BellRing size={18} className="text-accent" aria-hidden />{t("notifTitle")}</h3>
      <p className={`notice ${n.pushConfigured ? "notice-ok" : "notice-muted"}`}><Info size={16} className="mt-0.5 shrink-0" aria-hidden />{n.pushConfigured ? t("pushConfigured") : t("pushNotConfigured")}</p>
      {n.push.attempts === 0 && n.push.skipped === 0 ? <p className="font-semibold">{t("noAttempts")}</p> : (
        <dl className="grid grid-cols-3 gap-2 text-sm">
          <div className="panel-muted p-3"><dt className="muted">{t("accepted")}</dt><dd className="text-lg font-bold">{f.number(n.push.accepted)}</dd></div>
          <div className="panel-muted p-3"><dt className="muted">{t("failed")}</dt><dd className="text-lg font-bold">{f.number(n.push.failed)}</dd></div>
          <div className="panel-muted p-3"><dt className="muted">{t("skipped")}</dt><dd className="text-lg font-bold">{f.number(n.push.skipped)}</dd></div>
        </dl>
      )}
      <p className="muted text-xs">{t("acceptedHelp")}</p>
      {n.reasons.length > 0 && (
        <ul className="text-sm">{n.reasons.map((r) => <li key={r.reason} className="flex justify-between border-t border-line py-1.5"><span>{t(`reason_${r.reason}`)}</span><span className="font-semibold tabular-nums">{f.number(r.n)}</span></li>)}</ul>
      )}
      <div>
        <h4 className="font-semibold">{t("readinessTitle")}</h4>
        <p className="muted text-sm">{t("readyCount", { ready, total: n.readiness.length })}</p>
        <ul className="mt-2 space-y-1.5">
          {n.readiness.map((r) => (
            <li key={r.userId} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{r.name}</span>
              <Badge tone={!r.pushEnabled ? "muted" : r.subscriptions > 0 ? "ok" : "warn"} dot>{!r.pushEnabled ? t("readyOff") : r.subscriptions > 0 ? t("readyYes") : t("readyNo")}</Badge>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function CommandsSection({ a, limit = 10 }: { a: A; limit?: number }) {
  const t = useTranslations();
  const f = useFormatter();
  const c = a.commands;
  const fmt = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  return (
    <section className="space-y-2" aria-labelledby="cmd-h" data-tour="device-4">
      <h3 id="cmd-h" className="section-title">{t("an.cmdTitle")}</h3>
      <p className="muted text-sm">{t("an.cmdExplain")}</p>
      {!c.simulated && !c.valveValidated && <p className="notice notice-warn"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />{t("an.cmdValveNote")}</p>}
      {c.recent.length === 0 ? <EmptyState inline title={t("an.cmdNone")} /> : (
        <ol className="card divide-y divide-line p-0">
          {c.recent.slice(0, limit).map((x) => (
            <li key={x.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={["EXECUTED", "ACKNOWLEDGED"].includes(x.status) ? "ok" : ["FAILED", "EXPIRED", "UNCONFIRMED"].includes(x.status) ? "danger" : "gold"}>{t(`commandStatus.${x.status as "QUEUED"}`)}</Badge>
                <Badge tone={x.isSimulation ? "info" : "muted"}>{x.isSimulation ? t("an.cmdPractice") : t("an.cmdPhysical")}</Badge>
                {x.alertType && <span className="muted">{t(`alertType.${x.alertType as "POSSIBLE_LEAK"}`)}</span>}
              </div>
              <p className="mt-1">{t("an.cmdRequested", { time: fmt(x.requestedAt) })} {x.requester ? t("an.cmdBy", { name: x.requester }) : t("an.cmdByUnknown")}</p>
              <p className="muted">{x.lastAck ? t("an.cmdDeviceReport", { status: x.lastAck.reportedStatus, time: fmt(x.lastAck.at) }) : t("an.cmdNoReport")}
                {x.failureReason && ` · ${t("an.cmdFailure", { reason: x.failureReason })}`}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Device communication health: what the server actually knows, and what it does not measure. */
export function DeviceHealth({ a }: { a: A }) {
  const t = useTranslations("an");
  const f = useFormatter();
  const dur = useDuration();
  const d = a.device;
  if (!d) return <EmptyState inline icon={<Cpu size={20} aria-hidden />} title={t("noDeviceTitle")} body={t("coverageReason_no_device")} />;
  const fmt = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("noReport"));
  const s = a.sensor.summary;
  const sensor = (v: boolean | null) => (v === null ? t("sensorUnknown") : v ? t("sensorOk") : t("sensorBad"));
  const trouble = d.kind === "virtual" ? "virtual" : !d.lastSeenAt ? "never" : d.online === false ? "offline"
    : d.sensorsValid.mq6 === false || d.sensorsValid.mq2 === false ? "sensor" : "ok";
  // Current state vs. last report: when the device is offline, its sensor flags are only the
  // condition at last contact, and the household is NOT being monitored now.
  const monitoringNow = d.kind === "physical" ? d.online === true && d.sensorsValid.mq6 === true && d.sensorsValid.mq2 === true : null;
  const stale = (iso: string | null | undefined) => !!iso && Date.parse(a.generatedAt) - Date.parse(iso) > d.evidenceWindowMs;
  return (
    <div className="space-y-3" data-tour="device-2">
      <section className="card p-4 sm:p-5" aria-labelledby="dh-h">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="dh-h" className="section-title flex-1">{t("devHealth")}</h3>
          {d.kind === "physical"
            ? <Badge tone={d.online ? "ok" : "warn"} dot>{d.online ? <><Wifi size={12} aria-hidden />{t("online")}</> : <><WifiOff size={12} aria-hidden />{t("offline")}</>}</Badge>
            : <Badge tone="info" dot>{t("kindVirtual")}</Badge>}
        </div>
        <dl className="mt-3 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="muted">{t("devName")}</dt><dd className="font-semibold">{d.name} · <span className="font-mono text-xs">{d.serial}</span></dd></div>
          <div><dt className="muted">{t("devType")}</dt><dd className="font-semibold">{d.kind === "physical" ? t("kindPhysical") : t("kindVirtual")}</dd></div>
          {d.kind === "physical" && (
            <div className="sm:col-span-2" data-metric="monitoring-now">
              <dt className="muted">{t("monitoringNowLabel")}</dt>
              <dd className={`font-semibold ${monitoringNow ? "" : "text-warn"}`}>
                {monitoringNow ? t("monitoringNowYes") : !d.lastSeenAt ? t("monitoringNowNever") : d.online === false ? t("monitoringNowOffline") : t("monitoringNowSensor")}
              </dd>
            </div>
          )}
          <div><dt className="muted">{t("lastComm")}</dt><dd className="font-semibold">{fmt(d.lastSeenAt)}</dd></div>
          <div><dt className="muted">{t("pairedOn")}</dt><dd className="font-semibold">{fmt(d.pairedAt)}</dd></div>
          {d.kind === "physical" && <>
            <div><dt className="muted">{t("expectedInterval")}</dt><dd className="font-semibold">{dur(d.uploadIntervalMs)}</dd></div>
            <div><dt className="muted">{t("evidenceWindow")}</dt><dd className="font-semibold">{dur(d.evidenceWindowMs)}</dd></div>
            <div><dt className="muted">{t("firmware")}</dt><dd className="font-semibold">{d.firmware ?? t("notReported")}</dd></div>
            <div><dt className="muted">{d.online ? t("sensorsTitle") : t("sensorsLastReported")}</dt>
              <dd className={`font-semibold ${d.online ? "" : "text-ink-2"}`}>MQ-6 {sensor(d.sensorsValid.mq6)} · MQ-2 {sensor(d.sensorsValid.mq2)} · DHT22 {sensor(d.sensorsValid.dht)}</dd>
              {!d.online && d.lastSeenAt && <dd className="muted text-xs">{t("asOf", { time: fmt(d.lastSeenAt) })}</dd>}</div>
          </>}
        </dl>
        <p className="muted mt-3 text-xs">{t("heartbeatNote")}</p>
        <p className="muted text-xs">{t("unsupported")}</p>
      </section>
      <section className="card p-4 sm:p-5" aria-labelledby="lr-h" data-tour="device-3">
        <h3 id="lr-h" className="section-title">{t("latestReadings")}</h3>
        {a.source === "practice" && <Badge tone="info" dot>{t("badgePractice")}</Badge>}
        <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
          <div className="panel-muted p-3"><dt className="muted">{t("latestGas")}</dt>
            <dd className="font-semibold">{s?.latestGas ? `MQ-6 ${f.number(s.latestGas.mq6)} · MQ-2 ${f.number(s.latestGas.mq2)} ${t("unitRaw")}` : t("noReadings")}</dd>
            {s?.latestGas && <dd className="muted text-xs">{fmt(s.latestGas.at)}{stale(s.latestGas.at) && <> · <span className="font-semibold text-warn">{t("staleReading")}</span></>}</dd>}</div>
          <div className="panel-muted p-3"><dt className="muted">{t("latestEnv")}</dt>
            <dd className="font-semibold">{s?.latestEnv ? `${f.number(s.latestEnv.t)} °C · ${f.number(s.latestEnv.h)} %` : t("noReadings")}</dd>
            {s?.latestEnv && <dd className="muted text-xs">{fmt(s.latestEnv.at)}{stale(s.latestEnv.at) && <> · <span className="font-semibold text-warn">{t("staleReading")}</span></>}</dd>}</div>
        </dl>
      </section>
      <section className="card p-4 sm:p-5" aria-labelledby="tr-h" data-tour="device-5">
        <h3 id="tr-h" className="section-title">{t("troubleTitle")}</h3>
        <p className="mt-1 text-sm">{t(`tr_${trouble}`)}</p>
      </section>
    </div>
  );
}
