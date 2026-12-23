import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/server/auth";
import { AppHeader } from "@/components/AppHeader";
import { SystemNav } from "@/components/system/SystemNav";

export const dynamic = "force-dynamic";

/** Platform administration console (Phase 4). The role is checked on the server for every
 *  request here AND in every page and API route (layouts and pages render concurrently, so a
 *  layout redirect alone does not stop a page's queries). Household personal data stays behind
 *  RLS; platform figures come from aggregate-only database functions. */
export default async function SystemLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/system");
  if (user.systemRole !== "system_admin") redirect("/app");
  const [t, ts, tc] = await Promise.all([getTranslations("plat"), getTranslations("sys"), getTranslations("common")]);
  const items: Record<string, string> = {
    overview: t("nav.overview"), households: t("nav.households"), devices: t("nav.devices"), analytics: t("nav.analytics"),
    notifications: t("nav.notifications"), research: t("nav.research"), activity: t("nav.activity"), reports: t("nav.reports"), health: t("nav.health"),
    telemetry: ts("telemetry"), analysis: ts("analysis"), events: ts("events"), lab: ts("lab"), simulation: ts("simulation"), aiml: ts("aiml"),
  };
  return (
    <>
      <AppHeader user={user} area="system" />
      <div className="mx-auto max-w-7xl px-3 sm:px-4 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-6 lg:pt-5 print:block"
        style={{ paddingLeft: "max(.75rem, var(--safe-left))", paddingRight: "max(.75rem, var(--safe-right))" }}>
        <SystemNav labels={{ title: t("title"), role: t("role"), menu: t("menu"), close: tc("close"), groupPlatform: t("groupPlatform"), groupEngineering: t("groupEngineering"), items }} />
        <main id="main" className="min-w-0 pb-16 pt-3 lg:pt-0" style={{ paddingBottom: "max(4rem, calc(var(--safe-bottom) + 2rem))" }}>
          {children}
          <footer className="muted mt-8 border-t border-line pt-3 text-xs">
            <p>{t("privacy")}</p>
            <p className="mt-1">{t("prototype")}</p>
          </footer>
        </main>
      </div>
    </>
  );
}
