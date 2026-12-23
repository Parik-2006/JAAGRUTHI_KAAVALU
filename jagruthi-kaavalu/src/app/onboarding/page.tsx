import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server/auth";
import { deviceList } from "@/lib/server/queries";
import { Onboarding } from "@/components/onboarding/Onboarding";
import { BrandedShell } from "@/components/layout/BrandedShell";
import { HouseholdDataState, tenantProblem } from "@/components/household/HouseholdDataState";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/onboarding");
  if (!user.emailVerified) redirect("/auth/check-email");
  if (user.membership && user.membership.role !== "admin") redirect("/app");
  let devices: Awaited<ReturnType<typeof deviceList>> = [];
  if (user.membership) {
    try { devices = await deviceList(user as never); }
    catch (e) {
      // Phase 5.1: database tenancy mode, the household's own database is not ready yet (or unreachable)
      const problem = tenantProblem(e);
      if (!problem) throw e;
      return <BrandedShell context={user.membership.householdName}><HouseholdDataState problem={problem} /></BrandedShell>;
    }
  }
  const step = !user.membership ? 1 : devices.length === 0 ? 2 : 3;
  return (
    <BrandedShell context={user.membership?.householdName}><Onboarding initialStep={step} /></BrandedShell>
  );
}
