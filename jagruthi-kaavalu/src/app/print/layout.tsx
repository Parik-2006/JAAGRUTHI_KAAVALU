import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server/auth";
import { householdStatus } from "@/lib/server/queries";
import { StatusProvider } from "@/components/StatusProvider";
import { EmergencyOverlay } from "@/components/EmergencyOverlay";
import { HouseholdDataState, tenantProblem } from "@/components/household/HouseholdDataState";

export const dynamic = "force-dynamic";

/** Print documents (A4). No app header or navigation: the page is laid out for paper. The live
 *  emergency overlay still runs on screen, so an active emergency is never hidden behind a
 *  print preview (it is not printed). Each page guards itself as well (layout and page render
 *  concurrently). */
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login");
  if (user.membership?.role !== "admin") redirect("/app");
  let initial: Awaited<ReturnType<typeof householdStatus>>;
  try { initial = await householdStatus(user as never); }
  catch (e) {
    // Phase 5.1: database tenancy mode, the household's own database cannot be read (see /app layout)
    const problem = tenantProblem(e);
    if (!problem) throw e;
    return <main id="main" className="mx-auto max-w-2xl p-4"><HouseholdDataState problem={problem} /></main>;
  }
  return (
    <StatusProvider initial={initial}>
      <main id="main" className="print-root">{children}</main>
      <div className="print:hidden"><EmergencyOverlay /></div>
    </StatusProvider>
  );
}
