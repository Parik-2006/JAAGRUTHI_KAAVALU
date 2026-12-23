import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { platformActivity, platformSnapshot } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { parseRange } from "@/lib/domain/analytics";
import { ChartCard } from "@/components/charts/ChartCard";
import { CHART_COLORS } from "@/components/charts/colors";
import { InsightList, PageHead, Section, Stat, Unavailable } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";

export const dynamic = "force-dynamic";

export default async function PlatformOverview() {
  const user = await requireSystemPageUser();
  const range = parseRange({ range: "7d" });
  if (!range.ok) throw new Error("range");
  const [t, f, done, snap, recent] = await Promise.all([
    getTranslations("plat"), getFormatter(), tutorialState(user.id),
    platformSnapshot(user, range.value).catch(() => null), platformActivity(user, {}).catch(() => null),
  ]);
  const n = (v: number | undefined) => f.number(v ?? 0);
  const ago = (iso: string | null) => (iso ? f.relativeTime(new Date(iso), new Date()) : t("never"));
  const o = snap?.overview;
  const r = snap?.rollup;
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.overview")} intro={t("privacy")} tourKey="plat_overview" tourDone={done.includes("plat_overview")}
        actions={snap ? <span className="muted text-xs">{t("measuredAt", { time: f.dateTime(new Date(snap.health.measuredAt), { timeStyle: "short", dateStyle: "medium", timeZone: "Asia/Kolkata" }) })}</span> : null} />
      {!snap || !o ? <Unavailable /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4" data-tour="plat_overview-0">
            <Stat label={t("overview.households")} value={n(o.householdsTotal)} hint={t("overview.householdsHint", { archived: o.householdsArchived ?? 0, demo: o.householdsDemonstration ?? 0 })} href="/system/households" />
            <Stat label={t("overview.active")} value={n(o.householdsActive)} def={t("overview.activeDef")} href="/system/households?status=active" />
            <Stat label={t("overview.physical")} value={n(o.physicalTotal)} hint={t("overview.physicalHint", { paired: o.physicalPaired ?? 0, unpaired: o.physicalUnpaired ?? 0 })} href="/system/devices?filter=physical" />
            <Stat label={t("overview.virtual")} value={n(o.virtualTotal)} href="/system/devices?filter=virtual" />
            <Stat label={t("overview.connected")} value={n(o.physicalConnected)} def={t("overview.connectedDef")} href="/system/devices?filter=connected" />
            <Stat label={t("overview.disconnected")} value={n(o.physicalDisconnected)} tone={o.physicalDisconnected ? "warn" : undefined} href="/system/devices?filter=disconnected" />
            <Stat label={t("overview.neverReported")} value={n(o.physicalNeverReported)} href="/system/devices?filter=never_reported" />
            <Stat label={t("overview.monitoringNow")} value={n(o.physicalMonitoringNow)} def={t("overview.monitoringDef")} />
            <Stat label={t("overview.sensorFault")} value={n(o.physicalSensorFault)} tone={o.physicalSensorFault ? "warn" : undefined} href="/system/devices?filter=issues" />
            <Stat label={t("overview.incidents")} value={n(o.incidentsActiveReal)} tone={o.incidentsActiveReal ? "danger" : undefined}
              hint={t("overview.incidentsHint", { test: o.incidentsActiveTestMode ?? 0, practice: o.incidentsActivePractice ?? 0, demo: o.incidentsActiveDemonstration ?? 0 })} href="/system/analytics#incidents" />
            <Stat label={t("overview.rollups")} href="/system/health#rollups"
              value={r!.lastSuccessAt === null ? t("overview.rollupsNever") : r!.readyDirty > 0 ? t("overview.rollupsStale") : t("overview.rollupsOk")}
              tone={r!.readyDirty > 0 && (r!.lastSuccessAgeHours ?? 99) > 2 ? "warn" : undefined}
              hint={`${t("overview.lastRun", { when: ago(r!.lastSuccessAt) })} · ${t("overview.pending", { n: r!.readyDirty })}`} />
          </div>
          <p className="muted text-sm" data-tour="plat_overview-2">{t("demoExcluded")}</p>
          <div className="grid gap-4 xl:grid-cols-2">
            <Section title={t("overview.insights")} tour="plat_overview-1"><InsightList insights={snap.insights} /></Section>
            <ChartCard title={t("overview.statusChart")} explain={t("overview.statusExplain")} kind="bar" xKey="label" xFormat="raw" integer unit={t("an.devicesUnit")}
              series={[{ key: "n", label: t("an.devicesSeries"), color: CHART_COLORS.a }]}
              data={[
                { label: t("dev.conn.connected"), n: o.physicalConnected }, { label: t("dev.conn.disconnected"), n: o.physicalDisconnected },
                { label: t("dev.conn.never_reported"), n: o.physicalNeverReported }, { label: t("dev.filter.unpaired"), n: o.physicalUnpaired },
              ]} />
          </div>
        </>
      )}
      <Section title={t("overview.recent")}>
        {!recent ? <Unavailable compact /> : recent.items.length === 0 ? <p className="muted text-sm">{t("act.empty")}</p> : (
          <ul className="divide-y divide-line">
            {recent.items.slice(0, 6).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="font-mono [overflow-wrap:anywhere]">{e.action}</span>
                <Badge tone={e.outcome === "rejected" ? "danger" : "ok"}>{e.outcome === "rejected" ? t("act.rejected") : t("act.ok")}</Badge>
                <span className="muted ml-auto text-xs">{f.dateTime(new Date(e.at), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}</span>
              </li>
            ))}
          </ul>
        )}
        <Link href="/system/activity" className="btn btn-ghost btn-sm -ml-2 mt-2 min-h-11">{t("overview.viewAll")}</Link>
      </Section>
    </div>
  );
}
