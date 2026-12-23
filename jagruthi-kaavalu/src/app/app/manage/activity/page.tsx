import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { tutorialState } from "@/lib/server/queries";
import { householdActivity } from "@/lib/server/analytics/service";
import { ACTIVITY_FILTERS, type ActivityFilter } from "@/lib/server/analytics/repository";
import { Tour } from "@/components/Tour";
import { ActivityTimeline } from "@/components/analytics/ActivityTimeline";
import type { PageSearchParams } from "@/lib/server/analytics/page";

/** Household activity timeline for the administrator (RLS: own household, administrators only).
 *  Includes refused management attempts; never shows tokens, secrets or account-level events. */
export default async function ActivityPage({ searchParams }: { searchParams: PageSearchParams }) {
  const user = await requireHouseholdAdminPage();
  const raw = (await searchParams).filter;
  const filter = (ACTIVITY_FILTERS as readonly string[]).includes(String(raw)) ? (raw as ActivityFilter) : "all";
  const [first, done] = await Promise.all([householdActivity(user, filter, null), tutorialState(user.id)]);
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Tour tourKey="activity" completed={done.includes("activity")} /></div>
      <ActivityTimeline key={filter} filter={filter} first={first} />
    </div>
  );
}
