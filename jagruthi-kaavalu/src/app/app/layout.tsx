import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server/auth";
import { householdStatus } from "@/lib/server/queries";
import { AppHeader } from "@/components/AppHeader";
import { AppNav } from "@/components/AppNav";
import { StatusProvider } from "@/components/StatusProvider";
import { EmergencyOverlay } from "@/components/EmergencyOverlay";
import { stopAbandonedSimulations } from "@/lib/server/services/simulation";
import { asUser } from "@/lib/server/db";
import { DemoBanner } from "@/components/DemoBanner";
import { HouseholdDataState, householdLayoutProblem } from "@/components/household/HouseholdDataState";

export const dynamic = "force-dynamic";

/** Household shell. Phones: header, single column, fixed bottom navigation (content is padded
 *  so the bar never covers it). Tablet and desktop: side navigation plus a readable column,
 *  rather than a stretched phone layout. Print: a single block. (With the navigation hidden in
 *  print, the two-column grid used to place <main> in the 13.5rem navigation column.) */
export default async function HouseholdLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login");
  if (!user.membership) redirect(user.systemRole === "system_admin" ? "/system" : user.emailVerified ? "/onboarding" : "/auth/check-email");
  // Phase 5.1: in database tenancy mode the household's own database may be preparing, being upgraded or
  // unreachable. Show that honestly (no status, emergency guidance kept) instead of crashing the page or
  // reading any other data. Only tenancy errors are handled here; anything else still fails loudly.
  let initial: Awaited<ReturnType<typeof householdStatus>>;
  try {
    await stopAbandonedSimulations(user.membership.householdId);
    initial = await householdStatus(user as never);
  } catch (e) {
    // Phase 5.2: a membership that ended mid-request (archived, removed) shows "no access", not the error page
    const problem = householdLayoutProblem(e);
    if (!problem) throw e;
    return (
      <>
        <AppHeader user={user} area="app" />
        <main id="main" className="mx-auto w-full max-w-2xl px-4 pt-6 pb-10"><HouseholdDataState problem={problem} /></main>
      </>
    );
  }
  const [hh] = await asUser(user.id, (tx) => tx`select is_demonstration from public.households where id = ${user.membership!.householdId}`);
  return (
    <StatusProvider initial={initial} isDemonstration={!!hh?.is_demonstration}>
      <AppHeader user={user} area="app" />
      {hh?.is_demonstration && <DemoBanner />}
      <div className="mx-auto max-w-6xl md:grid md:grid-cols-[13.5rem_minmax(0,1fr)] md:gap-6 md:px-4 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10 print:block print:max-w-none print:px-0">
        <aside className="app-aside md:sticky md:top-[calc(var(--header-h)+var(--safe-top))] md:self-start md:pt-6">
          <AppNav />
        </aside>
        <main id="main" className="pb-nav mx-auto w-full max-w-4xl px-4 pt-4 md:px-0 md:pt-6" style={{ paddingLeft: "max(1rem, var(--safe-left))", paddingRight: "max(1rem, var(--safe-right))" }}>
          {children}
        </main>
      </div>
      <EmergencyOverlay />
    </StatusProvider>
  );
}
