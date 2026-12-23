import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Bell, ChevronRight, Cpu, Crown, FileText, HeartHandshake, History, ShieldAlert, Users } from "lucide-react";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { householdReadiness, incidentCoordination } from "@/lib/server/services/incidents";
import { deviceList, familyData, householdActivity, householdStatus, tutorialState } from "@/lib/server/queries";
import { householdAnalytics } from "@/lib/server/analytics/service";
import { insightInput } from "@/lib/server/analytics/page";
import { householdInsights } from "@/lib/domain/insights";
import { parseRange } from "@/lib/domain/analytics";
import { InsightsList, SummaryStats } from "@/components/analytics/Summary";
import { Tour } from "@/components/Tour";
import { StatusHero } from "@/components/household/StatusHero";
import { SeatMeter } from "@/components/manage/SeatMeter";
import { RenameHousehold } from "@/components/manage/RenameHousehold";
import { Badge } from "@/components/ui/Badge";

/** Household management overview for the administrator: identity, seats, safety status,
 *  shortcuts and recent security activity. Only real, backed data is shown. */
export default async function ManageOverview() {
  const user = await requireHouseholdAdminPage();
  const week = parseRange({ range: "7d" });
  if (!week.ok) throw new Error("unreachable");
  const [t, f, s, fam, devs, done, activity, a, ready, coord] = await Promise.all([
    getTranslations(), getFormatter(), householdStatus(user), familyData(user), deviceList(user), tutorialState(user.id), householdActivity(user, 5),
    householdAnalytics(user, week.value), householdReadiness(user), incidentCoordination(user),
  ]);
  const insights = householdInsights(insightInput(a, fam.invitations));
  // Phase 5: from the household read model (works in shared and database mode; the control-plane copy of
  // alert_events is empty in database mode).
  const active = s.activeIncidents.length;
  const admin = fam.members.find((m) => m.role === "admin");
  const Stat = ({ label, value, href, icon: Icon }: { label: string; value: string; href: string; icon: typeof Bell }) => (
    <Link href={href} className="card card-link flex items-center gap-3 p-3.5">
      <span className="icon-tile h-9 w-9 rounded-[11px]"><Icon size={18} aria-hidden /></span>
      <span className="min-w-0 flex-1"><span className="eyebrow block">{label}</span><span className="block text-lg font-bold">{value}</span></span>
      <ChevronRight size={18} className="shrink-0 text-ink-2" aria-hidden />
    </Link>
  );
  return (
    <div className="space-y-5">
      {/* 1. Household identity */}
      <section className="card p-4 sm:p-5" data-tour="manage-0" aria-labelledby="hh-h">
        <div className="flex flex-wrap items-start gap-3">
          <span className="icon-tile icon-tile-lg bg-gold-soft text-gold-text"><Crown size={22} aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <p className="eyebrow">{t("manage.householdTitle")}</p>
            <h2 id="hh-h" className="text-xl font-bold leading-snug [overflow-wrap:anywhere]">{fam.household.name}</h2>
            <p className="muted text-sm">{t("manage.yourRole")} · {t("manage.created", { date: f.dateTime(new Date(fam.household.createdAt), { dateStyle: "medium" }) })}</p>
          </div>
          <div className="flex w-full items-center justify-end gap-1 border-t border-line pt-2 sm:w-auto sm:border-0 sm:pt-0"><RenameHousehold current={fam.household.name} /><Tour tourKey="manage" completed={done.includes("manage")} /></div>
        </div>
        <div className="mt-4 border-t border-line pt-4">
          <SeatMeter seats={fam.seats} adminName={admin?.name} compact />
          <Link href="/app/manage/family" className="btn btn-soft btn-sm mt-3"><Users size={16} aria-hidden />{t("manage.manageFamily")}</Link>
        </div>
      </section>

      {/* 2. Safety status (the same honest status as Home) */}
      <StatusHero state={s.state} />

      {/* 3. Shortcuts backed by real data */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        <Stat icon={Bell} label={t("manage.activeAlerts")} value={String(active)} href="/app/alerts" />
        <Stat icon={Cpu} label={t("manage.device")} value={devs[0] ? (devs[0].kind === "virtual" ? t("an.kindVirtual") : devs[0].online ? t("home.online") : t("home.offline")) : t("an.noDeviceTitle")} href="/app/manage/device" />
        <Stat icon={FileText} label={t("an.reportShort")} value={t("an.reportShortValue")} href="/app/manage/reports?range=7d" />
      </div>

      {/* Phase 5: household readiness and incident coordination (counts only) */}
      <section className="card p-4 sm:p-5" aria-labelledby="ready-h" data-testid="admin-readiness">
        <h2 id="ready-h" className="section-title mb-3 flex items-center gap-2"><HeartHandshake size={20} className="text-accent" aria-hidden />{t("p5.manage.readinessTitle")}</h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([["members", ready.members], ["withPush", ready.membersWithPush], ["checklistComplete", ready.membersChecklistComplete], ["practised", ready.membersPractised]] as const).map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-surface p-3"><dt className="muted text-xs">{t(`p5.manage.${k}`)}</dt><dd className="text-xl font-bold">{v}</dd></div>
          ))}
        </dl>
        <p className="muted mt-2 text-xs">{t("p5.manage.readinessNote")}</p>
        <h3 className="mt-4 font-semibold">{t("p5.manage.coordTitle")}</h3>
        {coord.length === 0 ? <p className="muted mt-1 text-sm">{t("p5.manage.coordNone")}</p> : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {coord.map((c) => (
              <li key={c.id} className="py-2.5">
                <Link href={`/app/alerts/${c.id}`} className="link font-semibold">{t(`alertType.${c.type as "POSSIBLE_LEAK"}`)}</Link>
                <span className="muted"> · {f.dateTime(new Date(c.startedAt), { dateStyle: "medium", timeStyle: "short" })}</span>
                <p className="muted">{t("p5.manage.coordAcks", { count: c.acks })}{c.firstAckMinutes !== null && <> · {t("p5.manage.coordFirst", { minutes: c.firstAckMinutes })}</>}</p>
                <p className="muted">{t("p5.manage.coordResponses", { outside: c.outside, assistance: c.assistance })} · {t("p5.manage.coordPush", c.push)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Last 7 days, and what deserves attention */}
      <section className="space-y-2.5" aria-labelledby="wk-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="wk-h" className="section-title">{t("an.last7")}</h2>
          <Link href="/app/manage/analytics?range=7d" className="link text-sm">{t("an.openAnalytics")}</Link>
        </div>
        {a.source === "practice" && <p className="muted text-sm">{t("an.practiceBanner")}</p>}
        <SummaryStats a={a} linkTo="/app/manage/analytics?range=7d" />
      </section>
      <InsightsList insights={insights} />

      {/* 5. Recent security activity */}
      <section className="card p-4 sm:p-5" data-tour="manage-2" aria-labelledby="act-h">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id="act-h" className="section-title flex items-center gap-2"><History size={20} className="text-accent" aria-hidden />{t("manage.recentActivity")}</h2>
          <Link href="/app/manage/activity" className="link text-sm">{t("common.viewAll")}</Link>
        </div>
        {activity.length === 0 ? <p className="muted text-sm">{t("manage.noActivity")}</p> : (
          <ul className="divide-y divide-line">
            {activity.map((a, i) => {
              const key = `activity.${a.action.replace(/\./g, "_")}`;
              return (
                <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-2.5 text-sm">
                  {a.outcome === "rejected" && <Badge tone="danger"><ShieldAlert size={12} aria-hidden />{t("activity.rejected")}</Badge>}
                  <span className="font-semibold">{t.has(key) ? t(key) : t("activity.other")}</span>
                  <span className="muted">{a.device ? t("manage.device") : a.actor}</span>
                  <span className="muted ml-auto text-xs">{f.relativeTime(new Date(a.at))}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
