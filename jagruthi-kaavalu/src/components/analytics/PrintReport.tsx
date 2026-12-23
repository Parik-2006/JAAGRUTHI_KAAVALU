"use client";
import type { ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ChartCard } from "@/components/charts/ChartCard";
import { BrandLogo } from "@/components/branding/BrandLogo";
import { availabilityChart, envCharts, gasChart, incidentChart } from "./chartModels";
import { useDuration } from "./Summary";
import type { HouseholdAnalytics } from "@/lib/server/analytics/service";
import type { Insight } from "@/lib/domain/insights";

/** A4 at 96 dpi: 210 mm = 794 px; 14 mm margins leave 182 mm ≈ 688 px of content. */
export const A4_SHEET_PX = 794;
const FULL = 680, HALF = 332;

type A = HouseholdAnalytics;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="print-section" aria-labelledby={id}>
      <h2 id={id} className="print-h2">{title}</h2>
      {children}
    </section>
  );
}
function Tile({ label, value, hint, metric }: { label: string; value: string; hint?: string; metric?: string }) {
  return (
    <div className="print-tile" data-metric={metric}>
      <div className="print-tile-label">{label}</div>
      <div className="print-tile-value">{value}</div>
      {hint && <div className="print-tile-hint">{hint}</div>}
    </div>
  );
}

/** The printed household monitoring summary. Presentation only: all figures come from the one
 *  analytics payload `a` (one snapshot). Never called a certificate. */
export function PrintReport({ a, insights }: { a: A; insights: Insight[] }) {
  const t = useTranslations("an");
  const tp = useTranslations("print");
  const ti = useTranslations("insight");
  const tr = useTranslations();
  const f = useFormatter();
  const dur = useDuration();
  const fmt = (iso: string) => f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const fmtShort = (iso: string) => f.dateTime(new Date(iso), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? t("unavailable") : `${f.number(v, { maximumFractionDigits: 1 })} %`);
  const c = a.coverage && a.coverage.reason === null ? a.coverage : null;
  const s = a.sensor.summary;
  const d = a.device;
  const al = a.alerts;
  const n = a.notifications;
  const env = envCharts(a, t);
  const avail = availabilityChart(a, t);
  const params = (p: Insight["params"]) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === "since" ? fmt(String(v)) : v]));
  const source = a.household.isDemonstration ? tp("sourceDemo") : a.source === "practice" ? t("reportSourcePractice") : t("reportSourcePhysical");

  return (
    <article className="a4-sheet print-doc" aria-labelledby="rep-title" data-report-sheet>
      {/* ---------------------------------------------------------------- header */}
      <header className="print-header">
        <BrandLogo size={64} />
        <div className="min-w-0 flex-1">
          <p className="print-eyebrow">{t("reportEyebrow")}</p>
          <h1 id="rep-title" className="print-title">{a.household.name}</h1>
          <dl className="print-meta">
            <div className="print-meta-wide"><dt>{tp("period")}</dt><dd>{t("periodShown", { from: fmt(a.range.from), to: fmt(a.range.to) })}</dd></div>
            <div><dt>{tp("generated")}</dt><dd>{fmt(a.generatedAt)}</dd></div>
            <div className="print-meta-wide"><dt>{tp("dataSource")}</dt><dd data-metric="data-source">{source}</dd></div>
            <div><dt>{tp("timezone")}</dt><dd>{tp("ist")}</dd></div>
          </dl>
        </div>
      </header>
      <p className="print-disclaimer" role="note">{t("reportDisclaimer")}</p>
      {a.household.isDemonstration && <p className="print-disclaimer print-demo" role="note">{tr("demo.banner")}</p>}

      {/* ---------------------------------------------------------------- 1. summary */}
      <Section id="p-sum" title={tp("s1")}>
        <div className="print-tiles">
          <Tile metric="monitored" label={t("monitored")} value={c ? pct(c.monitoredPct) : t("unavailable")}
            hint={c ? t("measuredFor", { d: dur(c.totalMs) }) : a.coverage ? t(`coverageShort_${a.coverage.reason}`) : undefined} />
          <Tile metric="interruptions" label={t("interruptions")} value={c ? f.number(c.interruptions) : t("unavailable")}
            hint={c && c.longestGapMs !== null ? t("longest", { d: dur(c.longestGapMs) }) : undefined} />
          <Tile metric="incidents" label={t("incidents")} value={f.number(al.total)} hint={t("activeResolved", { active: al.active, resolved: al.resolved })} />
          <Tile metric="ack-median" label={t("ackMedian")} value={al.ack && al.ack.medianMs !== null ? dur(al.ack.medianMs) : t("noAckData")}
            hint={al.ack ? t("sample", { n: al.ack.acknowledged }) : t("ackPracticeShort")} />
        </div>
        <div className="print-two">
          <div>
            <h3 className="print-h3">{t("reportDevice")}</h3>
            {d ? (
              <dl className="print-kv">
                <div><dt>{t("devName")}</dt><dd>{d.name} · {d.serial}</dd></div>
                <div><dt>{t("devType")}</dt><dd>{d.kind === "physical" ? t("kindPhysical") : t("kindVirtual")}</dd></div>
                <div><dt>{t("lastComm")}</dt><dd>{d.lastSeenAt ? fmt(d.lastSeenAt) : t("noReport")}</dd></div>
                <div><dt>{tp("statusAtGeneration")}</dt><dd>{d.kind === "virtual" ? t("kindVirtual") : d.online ? t("online") : t("offline")}</dd></div>
                <div><dt>{t("readings")}</dt><dd>{f.number(s?.readings ?? 0)} ({t("validReadings")}: {f.number(s?.validGas ?? 0)})</dd></div>
                {d.kind === "physical" && <div><dt>{t("firmware")}</dt><dd>{d.firmware ?? t("notReported")}</dd></div>}
              </dl>
            ) : <p className="print-text">{t("coverageReason_no_device")}</p>}
          </div>
          <div>
            <h3 className="print-h3">{t("insightsTitle")}</h3>
            {insights.length === 0 ? <p className="print-text">{t("noInsights")}</p> : (
              <ul className="print-observations">
                {insights.map((i) => (
                  <li key={i.id}><span className={i.level === "attention" ? "print-flag-attn" : "print-flag-info"}>{i.level === "attention" ? tp("attention") : tp("note")}</span>{" "}
                    <strong>{ti(`${i.id}.title`, params(i.params))}</strong>. {ti(`${i.id}.body`, params(i.params))}</li>
                ))}
              </ul>
            )}
            <p className="print-small">{t("insightsNote")}</p>
          </div>
        </div>
      </Section>

      {/* ---------------------------------------------------------------- 2. sensor analytics */}
      <Section id="p-sensor" title={tp("s2")}>
        <ChartCard {...gasChart(a, t)} variant="print" printWidth={FULL} height={220} />
        {s && (
          <p className="print-small">
            {(["mq6", "mq2"] as const).map((k) => `${t(k)}: ${s[k].max === null ? t("noReadings") : t("minAvgMax", { min: f.number(s[k].min!), avg: f.number(s[k].avg!), max: f.number(s[k].max!) })}`).join(" · ")}
          </p>
        )}
        <div className="print-charts-two">
          <ChartCard {...env.temperature} variant="print" printWidth={HALF} height={170} />
          <ChartCard {...env.humidity} variant="print" printWidth={HALF} height={170} />
        </div>
        <p className="print-small">{t("thresholdNote")} {t("envNote")}</p>
      </Section>

      {/* ---------------------------------------------------------------- 3. monitoring and incidents */}
      <Section id="p-mon" title={tp("s3")}>
        {c ? (
          <>
            <p className="print-small">{t("measuredSpan", { from: fmt(c.from), to: fmt(c.to) })}</p>
            <div className="print-tiles">
              <Tile label={t("monitored")} value={pct(c.monitoredPct)} hint={t("monitoredHelp")} />
              <Tile label={t("connected")} value={pct(c.connectedPct)} hint={t("connectedHelp")} />
              <Tile label={t("gapTotal")} value={dur(c.gapMs)} hint={t("interruptionsN", { n: c.interruptions })} />
              <Tile label={t("evidenceWindow")} value={dur(c.evidenceWindowMs)} />
            </div>
            {avail && c.daily.length > 1 && <ChartCard {...avail} variant="print" printWidth={FULL} height={160} />}
            <h3 className="print-h3">{t("gapsTitle")}</h3>
            {c.gaps.length === 0 ? <p className="print-text">{t("noGaps")}</p> : (
              <table className="print-table">
                <thead><tr><th>{tp("from")}</th><th>{tp("to")}</th><th className="num">{tp("duration")}</th></tr></thead>
                <tbody>{c.gaps.slice(0, 8).map((g, i) => <tr key={i}><td>{fmtShort(g.from)}</td><td>{fmtShort(g.to)}</td><td className="num">{dur(g.ms)}</td></tr>)}</tbody>
              </table>
            )}
            <p className="print-small">{t("coverageDef", { window: dur(c.evidenceWindowMs) })}</p>
          </>
        ) : <p className="print-text">{t(`coverageReason_${a.coverage?.reason ?? "no_device"}`)}</p>}

        <h3 className="print-h3">{t("secAlerts")}</h3>
        {a.household.activeNow > 0 && <p className="print-disclaimer">{t("activeNowNotice", { n: a.household.activeNow })}</p>}
        {al.total === 0 ? <p className="print-text"><strong>{t("noAlerts")}.</strong> {t("noAlertsBody")}</p> : (
          <>
            <ChartCard {...incidentChart(a, t, tr)} variant="print" printWidth={FULL} height={150} />
            <table className="print-table">
              <thead><tr><th>{tr("severity.critical")}</th><th>{tr("severity.warning")}</th><th>{tr("severity.info")}</th><th>{t("activeResolvedLabel")}</th><th>{t("durationMedian")}</th></tr></thead>
              <tbody><tr><td>{al.bySeverity.critical}</td><td>{al.bySeverity.warning}</td><td>{al.bySeverity.info}</td><td>{al.active} / {al.resolved}</td><td>{dur(al.duration.medianMs)} ({t("sample", { n: al.duration.n })})</td></tr></tbody>
            </table>
          </>
        )}
        {a.source === "physical" && (al.other.practice > 0 || al.other.testMode > 0) && <p className="print-small">{t("otherIncidents", { practice: al.other.practice, test: al.other.testMode })}</p>}
        <div className="print-two">
          <div className="print-block">
            <h3 className="print-h3">{t("ackTitle")}</h3>
            <p className="print-small">{t("ackExplain")}</p>
            {!al.ack ? <p className="print-text">{t("ackPractice")}</p> : al.ack.acknowledged === 0 ? <p className="print-text font-semibold">{t("noAckData")}</p> : (
              <dl className="print-kv">
                <div><dt>{t("ackMedianLabel")}</dt><dd>{dur(al.ack.medianMs)}</dd></div>
                <div><dt>{t("ackMeanLabel")}</dt><dd>{dur(al.ack.meanMs)}</dd></div>
                <div><dt>{t("ackMaxLabel")}</dt><dd>{dur(al.ack.maxMs)}</dd></div>
                <div><dt>{t("ackCount")}</dt><dd>{t("ackStats", { acked: al.ack.acknowledged, n: al.ack.n })}</dd></div>
              </dl>
            )}
            {al.ack && al.ack.unacknowledged > 0 && <p className="print-text font-semibold">{t("unacked", { n: al.ack.unacknowledged })}</p>}
          </div>
          <div className="print-block">
            <h3 className="print-h3">{t("notifTitle")}</h3>
            <p className="print-small">{n.pushConfigured ? t("pushConfigured") : t("pushNotConfigured")}</p>
            {n.push.attempts === 0 && n.push.skipped === 0 ? <p className="print-text">{t("noAttempts")}</p> : (
              <dl className="print-kv">
                <div><dt>{t("accepted")}</dt><dd>{n.push.accepted}</dd></div>
                <div><dt>{t("failed")}</dt><dd>{n.push.failed}</dd></div>
                <div><dt>{t("skipped")}</dt><dd>{n.push.skipped}{n.reasons.length > 0 && ` (${n.reasons.map((r) => `${t(`reason_${r.reason}`)}: ${r.n}`).join(", ")})`}</dd></div>
              </dl>
            )}
            <p className="print-small">{t("acceptedHelp")}</p>
            <p className="print-text">{t("readyCount", { ready: n.readiness.filter((r) => r.subscriptions > 0 && r.pushEnabled).length, total: n.readiness.length })}</p>
          </div>
        </div>
      </Section>

      {/* ---------------------------------------------------------------- 4. commands and limitations */}
      <Section id="p-cmd" title={tp("s4")}>
        <p className="print-small">{t("cmdExplain")}</p>
        {!a.commands.simulated && !a.commands.valveValidated && <p className="print-disclaimer">{t("cmdValveNote")}</p>}
        {a.commands.recent.length === 0 ? <p className="print-text">{t("cmdNone")}</p> : (
          <table className="print-table">
            <thead><tr><th>{tp("requested")}</th><th>{tp("sourceCol")}</th><th>{tp("status")}</th><th>{tp("deviceReport")}</th><th>{tp("requestedBy")}</th></tr></thead>
            <tbody>{a.commands.recent.slice(0, 15).map((x) => (
              <tr key={x.id}>
                <td>{fmtShort(x.requestedAt)}</td>
                <td>{x.isSimulation ? t("cmdPractice") : t("cmdPhysical")}</td>
                <td>{tr(`commandStatus.${x.status as "QUEUED"}`)}{x.failureReason ? ` (${x.failureReason})` : ""}</td>
                <td>{x.lastAck ? `${x.lastAck.reportedStatus}, ${fmtShort(x.lastAck.at)}` : t("cmdNoReport")}</td>
                <td>{x.requester ?? t("cmdByUnknown")}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        <h3 className="print-h3">{t("reportLimits")}</h3>
        <ul className="print-list">
          {(["lim1", "lim2", "lim3", "lim4", "lim5", "lim6"] as const).map((k) => <li key={k}>{t(k)}</li>)}
          <li>{t("unsupported")}</li>
        </ul>
        <p className="print-footer">{tp("footer", { time: fmt(a.generatedAt) })}</p>
      </Section>
    </article>
  );
}
