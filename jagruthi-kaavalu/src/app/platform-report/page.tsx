import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { requireSystemPageUser } from "@/lib/server/auth";
import { incidentAnalytics, platformAudit, platformSnapshot } from "@/lib/server/platform";
import { parseRange } from "@/lib/domain/analytics";
import { databaseTenancy } from "@/lib/server/tenancy/household";
import { FitToWidth } from "@/components/analytics/FitToWidth";
import { PrintButton } from "@/components/analytics/PrintButton";
import { A4_SHEET_PX } from "@/components/analytics/PrintReport";
import { BrandLogo } from "@/components/branding/BrandLogo";
import { ChartCard } from "@/components/charts/ChartCard";
import { CHART_COLORS } from "@/components/charts/colors";

export const metadata = { robots: { index: false } };

/** Platform operational report (A4). One snapshot of the same aggregate service the console uses. */
export default async function PlatformReport({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await requireSystemPageUser();
  const key = ["24h", "7d", "30d"].includes((await searchParams).range ?? "") ? (await searchParams).range! : "7d";
  const pr = parseRange({ range: key });
  if (!pr.ok) throw new Error("range");
  const r = pr.value;
  const [t, f, s, inc] = await Promise.all([getTranslations("plat"), getFormatter(), platformSnapshot(user, r), incidentAnalytics(user, r).catch(() => null)]);
  await platformAudit(user.id, "platform.report", { range: key }).catch(() => {});
  const fmt = (d: Date | string | null) => (d ? f.dateTime(new Date(d), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? "--" : `${f.number(v)} %`);
  const o = s.overview;
  const Tile = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
    <div className="print-tile"><div className="print-tile-label">{label}</div><div className="print-tile-value">{value}</div>{hint && <div className="print-tile-hint">{hint}</div>}</div>
  );
  const info = s.health.database.info as null | { databaseBytes?: number; latestMigration?: string };
  return (
    <div className="print-preview">
      <div className="print-toolbar print:hidden" role="region" aria-label={t("pr.title")}>
        <Link href={`/system/reports?range=${key}`} className="btn btn-secondary btn-sm"><ArrowLeft size={16} aria-hidden />{t("pr.backBtn")}</Link>
        <PrintButton />
        <p className="muted basis-full text-xs">{t("rp.printHint")}</p>
      </div>
      <FitToWidth width={A4_SHEET_PX}>
        <article className="a4-sheet print-doc" aria-labelledby="prep-title" data-report-sheet>
          <header className="print-header">
            <BrandLogo size={64} />
            <div className="min-w-0 flex-1">
              <p className="print-eyebrow">{t("title")}</p>
              <h1 id="prep-title" className="print-title">{t("pr.title")}</h1>
              <dl className="print-meta">
                <div className="print-meta-wide"><dt>{t("period")}</dt><dd>{t("periodLabel", { from: fmt(r.from), to: fmt(r.to) })}</dd></div>
                <div><dt>{t("pr.generated", { time: "" }).trim()}</dt><dd>{fmt(s.health.measuredAt)}</dd></div>
                <div className="print-meta-wide"><dt>{t("pr.classification")}</dt><dd>{t("pr.classText")}</dd></div>
              </dl>
            </div>
          </header>
          <p className="print-disclaimer" role="note">{t("prototype")}</p>

          <section className="print-section" aria-labelledby="ps-sum">
            <h2 id="ps-sum" className="print-h2">{t("pr.summary")}</h2>
            <div className="print-tiles">
              <Tile label={t("overview.households")} value={f.number(o.householdsTotal ?? 0)} hint={t("overview.householdsHint", { archived: o.householdsArchived ?? 0, demo: o.householdsDemonstration ?? 0 })} />
              <Tile label={t("overview.active")} value={f.number(o.householdsActive ?? 0)} />
              <Tile label={t("overview.physical")} value={f.number(o.physicalTotal ?? 0)} hint={t("overview.physicalHint", { paired: o.physicalPaired ?? 0, unpaired: o.physicalUnpaired ?? 0 })} />
              <Tile label={t("overview.connected")} value={f.number(o.physicalConnected ?? 0)} hint={`${t("overview.disconnected")}: ${o.physicalDisconnected ?? 0} · ${t("overview.neverReported")}: ${o.physicalNeverReported ?? 0}`} />
              <Tile label={t("overview.incidents")} value={f.number(o.incidentsActiveReal ?? 0)} />
              <Tile label={t("nt.configured")} value={s.notifications.configured ? t("yes") : t("no")} hint={`${t("nt.accepted")}: ${s.notifications.push.accepted} · ${t("nt.failed")}: ${s.notifications.push.failed}`} />
            </div>
            <h3 className="print-h3">{t("overview.insights")}</h3>
            {s.insights.length === 0 ? <p className="print-text">{t("overview.noInsights")}</p> : (
              <ul className="print-list">{s.insights.map((i) => <li key={i.id}><b>{t(`sev.${i.severity}`)}:</b> {t(`insight.${i.id}.t`, { metric: i.metric })}. {t(`insight.${i.id}.d`, { metric: i.metric })}</li>)}</ul>
            )}
          </section>

          <section className="print-section" aria-labelledby="ps-fleet">
            <h2 id="ps-fleet" className="print-h2">{t("pr.fleet")}</h2>
            <div className="print-tiles">
              <Tile label={t("an.fleetMonitored")} value={pct(s.fleet?.fleet.monitoredPct)} />
              <Tile label={t("an.fleetConnected")} value={pct(s.fleet?.fleet.connectedPct)} />
              <Tile label={t("an.pending")} value={pct(s.fleet?.fleet.pendingPct)} />
              <Tile label={t("an.repeated")} value={f.number(s.fleet?.fleet.repeatedInterruptions ?? 0)} />
            </div>
            <p className="print-small">{t("an.connExplain")} {t("an.noHeartbeat")}</p>
            {s.fleet && <div className="print-figure"><ChartCard variant="print" printWidth={680} height={180} title={t("an.dailyChart")} explain={t("an.dailyExplain")} kind="bar" xFormat="date"
              unit={t("an.pctUnit")} yDomain={[0, 100]} series={[{ key: "monitoredPct", label: t("an.fleetMonitored"), color: CHART_COLORS.a }]}
              data={s.fleet.daily.map((d) => ({ at: d.day, monitoredPct: d.monitoredPct }))} /></div>}
            {inc && <div className="print-figure"><ChartCard variant="print" printWidth={680} height={170} title={t("an.incDaily")} explain={t("an.incDailyExplain")} kind="bar" xFormat="date" integer
              unit={t("an.incidentsUnit")} series={[{ key: "critical", label: t("sev.critical"), color: CHART_COLORS.d, stack: "s" }, { key: "warning", label: t("sev.warning"), color: CHART_COLORS.b, stack: "s" }, { key: "info", label: t("sev.info"), color: CHART_COLORS.c, stack: "s" }]}
              data={inc.daily.map((d) => ({ at: d.day, critical: d.critical, warning: d.warning, info: d.info }))} /></div>}
            {inc && <p className="print-small">{inc.ack.suppressed ? t("an.ackSuppressed") : `${t("an.ack")}: ${t("an.ackMedian")} ${Math.round(inc.ack.medianS ?? 0)} s`} {t("an.noForecast")}</p>}
            <h3 className="print-h3">{t("an.firmware")}</h3>
            <table className="print-table"><thead><tr><th>{t("dev.firmware")}</th><th>{t("dev.col.type")}</th><th>{t("an.devicesSeries")}</th><th>{t("an.fwConnected")}</th></tr></thead>
              <tbody>{s.firmware.map((x) => <tr key={`${x.firmware}-${x.kind}`}><td>{x.firmware ?? t("an.fwUnknown")}</td><td>{t(`dev.kind.${x.kind}`)}</td><td>{x.devices}</td><td>{x.connected}</td></tr>)}</tbody></table>
          </section>

          <section className="print-section" aria-labelledby="ps-db">
            <h2 id="ps-db" className="print-h2">{t("pr.dbm")}</h2>
            <div className="print-tiles">
              <Tile label={t("hl.size")} value={info?.databaseBytes ? `${f.number(info.databaseBytes / 1_048_576, { maximumFractionDigits: 1 })} MB` : t("unavailable")} />
              <Tile label={t("hl.readyDirty")} value={f.number(s.rollup.readyDirty)} />
              <Tile label={t("hl.lastSuccess")} value={fmt(s.rollup.lastSuccessAt)} />
              <Tile label={t("hl.backfill")} value={s.rollup.backfillComplete ? t("hl.backfillDone") : t("hl.backfillPending", { when: fmt(s.rollup.backfillEnqueuedFrom) })} />
            </div>
            <p className="print-small">{t("hl.rawDays", { days: s.health.app.rawRetentionDays })} · {t("hl.rollupDays")} · {t("hl.identity")}: {s.health.database.identity?.superuser || s.health.database.identity?.bypassRls ? t("hl.privileged") : t("hl.restricted")}</p>
          </section>

          {s.research && <section className="print-section" aria-labelledby="ps-rs">
            <h2 id="ps-rs" className="print-h2">{t("pr.research")}</h2>
            <div className="print-tiles">
              <Tile label={t("rs.consenting")} value={f.number(Number(s.research.households.consenting))} />
              <Tile label={t("rs.src.eligible")} value={f.number(Number(s.research.eligible.readings))} />
              <Tile label={t("rs.validGas")} value={pct(s.research.quality.validGasPct)} />
            </div>
            <p className="print-small">{t("rs.reid")}</p>
          </section>}

          <section className="print-section" aria-labelledby="ps-lim">
            <h2 id="ps-lim" className="print-h2">{t("pr.limits")}</h2>
            <ul className="print-list">{(["proto", "hardware", "heartbeat", "push", "demo", databaseTenancy() ? "tenancyDatabase" : "tenancyShared", "pending"] as const).map((k) => <li key={k}>{t(`pr.limit.${k}`)}</li>)}</ul>
          </section>
          <footer className="print-footer">{t("pr.page")} · {fmt(s.health.measuredAt)}</footer>
        </article>
      </FitToWidth>
    </div>
  );
}
