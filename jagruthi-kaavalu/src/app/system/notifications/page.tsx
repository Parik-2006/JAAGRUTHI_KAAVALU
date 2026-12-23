import { getFormatter, getTranslations } from "next-intl/server";
import { CheckCircle2, CircleOff } from "lucide-react";
import { requireSystemPageUser } from "@/lib/server/auth";
import { notificationHealth, platformSafetyReadiness } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { parseRange } from "@/lib/domain/analytics";
import { ChartCard } from "@/components/charts/ChartCard";
import { CHART_COLORS } from "@/components/charts/colors";
import { KV, PageHead, PeriodLinks, Section, Stat, Unavailable } from "@/components/system/Platform";

export const dynamic = "force-dynamic";

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await requireSystemPageUser();
  const key = ["24h", "7d", "30d"].includes((await searchParams).range ?? "") ? (await searchParams).range! : "7d";
  const pr = parseRange({ range: key });
  if (!pr.ok) throw new Error("range");
  const [t, f, done, n, ready, p5] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id), notificationHealth(user, pr.value).catch(() => null),
    platformSafetyReadiness(user).catch(() => null), getTranslations("p5.plat")]);
  const small = (v: number | null) => (v === null ? p5("small") : f.number(v));
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.notifications")} intro={t("nt.intro")} tourKey="plat_notifications" tourDone={done.includes("plat_notifications")} />
      <PeriodLinks path="/system/notifications" current={key} />
      {!n ? <Unavailable /> : (
        <>
          <div data-tour="plat_notifications-0" className={`card flex items-start gap-3 p-4 ${n.configured ? "" : "border-warn/50"}`}>
            {n.configured ? <CheckCircle2 aria-hidden className="mt-0.5 shrink-0 text-accent" /> : <CircleOff aria-hidden className="mt-0.5 shrink-0 text-warn" />}
            <p className="font-semibold">{n.configured ? t("nt.configured") : t("nt.notConfigured")}</p>
          </div>
          <Section title={t("nt.attempts")} explain={t("nt.acceptNote")} tour="plat_notifications-1">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-5">
              <Stat label={t("nt.accepted")} value={f.number(n.push.accepted)} />
              <Stat label={t("nt.failed")} value={f.number(n.push.failed)} tone={n.push.failed ? "warn" : undefined} />
              <Stat label={t("nt.skipped")} value={f.number(n.push.skipped)} />
              <Stat label={t("nt.acceptedPct")} value={n.push.acceptedPct === null ? t("unavailable") : `${f.number(n.push.acceptedPct)} %`} hint={`${t("nt.attempts")}: ${f.number(n.push.attempts)}`} />
              <Stat label={t("nt.inApp")} value={f.number(n.inApp)} />
            </div>
            <div className="mt-4">
              <ChartCard title={t("nt.daily")} explain={t("nt.dailyExplain")} kind="bar" xFormat="date" integer unit={t("nt.attempts")}
                series={[{ key: "accepted", label: t("nt.accepted"), color: CHART_COLORS.a, stack: "s" }, { key: "failed", label: t("nt.failed"), color: CHART_COLORS.d, stack: "s" }, { key: "skipped", label: t("nt.skipped"), color: CHART_COLORS.e, stack: "s" }]}
                data={n.daily.map((d) => ({ at: d.day, accepted: d.accepted, failed: d.failed, skipped: d.skipped }))} />
            </div>
          </Section>
          <div className="grid gap-4 xl:grid-cols-2">
            <Section title={t("nt.reasons")} tour="plat_notifications-2">
              {n.reasons.length === 0 ? <p className="muted text-sm">{t("none")}</p> : (
                <KV items={n.reasons.map((r) => [t(`nt.reason.${r.reason}`), f.number(r.n)] as [string, string])} />
              )}
            </Section>
            <Section title={t("nt.subs")}>
              <KV items={[
                [t("nt.subActive"), f.number(n.subscriptions.active)], [t("nt.subAccounts"), f.number(n.subscriptions.accountsWithActive)],
                [t("nt.subRetrying"), f.number(n.subscriptions.activeWithRecentFailures)], [t("nt.subRevokedFail"), f.number(n.subscriptions.revokedAfterFailures)],
                [t("nt.subRevokedOther"), f.number(n.subscriptions.revokedOther)],
                [t("nt.lastAcceptance"), n.subscriptions.lastProviderAcceptance ? f.dateTime(new Date(n.subscriptions.lastProviderAcceptance), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never")],
              ]} />
            </Section>
          </div>
          {ready && (
            <Section title={p5("title")} explain={p5("note")}>
              <div data-testid="platform-readiness"><KV items={[
                [p5("usersWithPush"), small(ready.usersWithPush)], [p5("subscriptions"), small(ready.subscriptions)],
                [p5("usersPractised"), small(ready.usersPractised)], [p5("completions"), small(ready.completions)],
                [p5("checklistStarted"), small(ready.checklistStarted)],
              ]} /></div>
            </Section>
          )}
          <p className="muted text-sm">{t("nt.noSend")}</p>
        </>
      )}
    </div>
  );
}
