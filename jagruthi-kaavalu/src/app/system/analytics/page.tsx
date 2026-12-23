import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { fleetConnectivity, firmwareInventory, incidentAnalytics } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { parseRange } from "@/lib/domain/analytics";
import { ChartCard } from "@/components/charts/ChartCard";
import { CHART_COLORS } from "@/components/charts/colors";
import { KV, PageHead, PeriodLinks, Section, Stat, Unavailable } from "@/components/system/Platform";

export const dynamic = "force-dynamic";

export default async function PlatformAnalytics({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await requireSystemPageUser();
  const sp = await searchParams;
  const key = ["24h", "7d", "30d"].includes(sp.range ?? "") ? sp.range! : "7d";
  const pr = parseRange({ range: key });
  if (!pr.ok) throw new Error("range");
  const range = pr.value;
  const [t, f, done, fleet, inc, fw] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id),
    fleetConnectivity(user, range).catch(() => null), incidentAnalytics(user, range).catch(() => null), firmwareInventory(user).catch(() => null)]);
  const pct = (v: number | null) => (v === null ? "--" : `${f.number(v, { maximumFractionDigits: 1 })} %`);
  const hrs = (ms: number) => `${f.number(ms / 3_600_000, { maximumFractionDigits: 1 })} h`;
  const dur = (s: number | null) => (s === null ? "--" : s < 120 ? `${f.number(Math.round(s))} s` : `${f.number(s / 60, { maximumFractionDigits: 1 })} min`);
  const period = t("periodLabel", { from: f.dateTime(range.from, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }), to: f.dateTime(range.to, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) });
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.analytics")} intro={period} tourKey="plat_analytics" tourDone={done.includes("plat_analytics")} />
      <PeriodLinks path="/system/analytics" current={key} />
      <Section id="connectivity" title={t("an.connectivity")} explain={t("an.connExplain")} tour="plat_analytics-1">
        {!fleet ? <Unavailable /> : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-5">
              <Stat label={t("an.fleetMonitored")} value={pct(fleet.fleet.monitoredPct)} />
              <Stat label={t("an.fleetConnected")} value={pct(fleet.fleet.connectedPct)} />
              <Stat label={t("an.pending")} value={hrs(fleet.fleet.pendingMs)} hint={fleet.fleet.pendingPct === null ? undefined : pct(fleet.fleet.pendingPct)} />
              <Stat label={t("an.measuredDevices")} value={f.number(fleet.fleet.devices)} hint={hrs(fleet.fleet.measuredMs)} />
              <Stat label={t("an.repeated")} value={f.number(fleet.fleet.repeatedInterruptions)} tone={fleet.fleet.repeatedInterruptions ? "warn" : undefined} />
            </div>
            <ul className="muted list-disc space-y-1 pl-5 text-sm">
              <li>{t("an.connVsMon")}</li><li>{t("an.noHeartbeat")}</li><li>{t("an.pendingExplain")}</li><li>{t("demoExcluded")}</li>
            </ul>
            <div className="grid gap-4 xl:grid-cols-2">
              <ChartCard title={t("an.dailyChart")} explain={t("an.dailyExplain")} kind="bar" xFormat="date" unit={t("an.pctUnit")} yDomain={[0, 100]}
                series={[{ key: "monitoredPct", label: t("an.fleetMonitored"), color: CHART_COLORS.a }, { key: "connectedPct", label: t("an.fleetConnected"), color: CHART_COLORS.f }]}
                data={fleet.daily.map((d) => ({ at: d.day, monitoredPct: d.monitoredPct, connectedPct: d.connectedPct }))} />
              <ChartCard title={t("an.distChart")} explain={t("an.distExplain")} kind="bar" xKey="label" xFormat="raw" integer unit={t("an.devicesUnit")}
                series={[{ key: "n", label: t("an.devicesSeries"), color: CHART_COLORS.c }]}
                data={(["99", "95", "80", "lt80", "none"] as const).map((b) => ({ label: t(`an.band.${b}`), n: fleet.distribution[b] ?? 0 }))} />
            </div>
          </div>
        )}
      </Section>
      <Section id="incidents" title={t("an.incidents")} explain={t("an.incExplain")} tour="plat_analytics-2">
        {!inc ? <Unavailable /> : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-5">
              <Stat label={t("an.provReal")} value={f.number(inc.byProvenance.real)} />
              <Stat label={t("an.activeNow")} value={f.number(inc.activeReal)} tone={inc.activeReal ? "danger" : undefined} />
              <Stat label={t("an.provTest")} value={f.number(inc.byProvenance.test_mode)} />
              <Stat label={t("an.provPractice")} value={f.number(inc.byProvenance.practice)} />
              <Stat label={t("an.provDemo")} value={f.number(inc.byProvenance.demonstration)} />
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              <ChartCard title={t("an.incDaily")} explain={t("an.incDailyExplain")} kind="bar" xFormat="date" integer unit={t("an.incidentsUnit")}
                series={[{ key: "critical", label: t("sev.critical"), color: CHART_COLORS.d, stack: "s" }, { key: "warning", label: t("sev.warning"), color: CHART_COLORS.b, stack: "s" }, { key: "info", label: t("sev.info"), color: CHART_COLORS.c, stack: "s" }]}
                data={inc.daily.map((d) => ({ at: d.day, critical: d.critical, warning: d.warning, info: d.info }))} />
              <ChartCard title={t("an.incType")} explain={t("an.incExplain")} kind="bar" xKey="label" xFormat="raw" integer unit={t("an.incidentsUnit")}
                series={[{ key: "n", label: t("an.provReal"), color: CHART_COLORS.a }]}
                data={Object.entries(inc.byType).map(([k, n]) => ({ label: k, n }))} />
            </div>
            <div className="rounded-card border border-line p-3.5">
              <h3 className="font-semibold">{t("an.ack")}</h3>
              {inc.ack.suppressed ? <p className="muted mt-1 text-sm">{t("an.ackSuppressed")}</p> : (
                <KV items={[[t("an.ackMedian"), dur(inc.ack.medianS)], [t("an.ackP90"), dur(inc.ack.p90S)]]} />
              )}
              <p className="muted mt-2 text-xs">{t("an.ackSample", { acked: inc.ack.acknowledged, n: inc.ack.incidents, hh: inc.ack.households })}</p>
            </div>
            <p className="muted text-sm">{t("an.noForecast")}</p>
          </div>
        )}
      </Section>
      <Section id="firmware" title={t("an.firmware")} explain={t("an.fwExplain")} tour="plat_analytics-3">
        {!fw ? <Unavailable /> : (
          <div className="space-y-3">
            <ChartCard title={t("an.fwChart")} explain={t("an.fwExplain")} kind="bar" xKey="label" xFormat="raw" integer unit={t("an.devicesUnit")}
              series={[{ key: "devices", label: t("an.devicesSeries"), color: CHART_COLORS.a }, { key: "connected", label: t("an.fwConnected"), color: CHART_COLORS.f }]}
              data={fw.map((x) => ({ label: `${x.firmware ?? t("an.fwUnknown")} (${t(`dev.kind.${x.kind}`)})`, devices: x.devices, connected: x.connected }))} />
            <p className="muted text-sm">{t("an.fwPolicy")}</p>
          </div>
        )}
      </Section>
    </div>
  );
}
