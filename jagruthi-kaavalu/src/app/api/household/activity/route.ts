import { route } from "@/lib/server/api";
import { requireHouseholdAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { householdActivity } from "@/lib/server/analytics/service";
import { ACTIVITY_FILTERS, type ActivityFilter } from "@/lib/server/analytics/repository";

export const dynamic = "force-dynamic";

/** One page (30 events) of the household security timeline. ?filter=all|family|device|admin|security&cursor=<iso>_<id> */
export const GET = route(undefined, async (_i, { req }) => {
  const u = await requireHouseholdAdmin();
  const q = req.nextUrl.searchParams;
  const filter = (q.get("filter") ?? "all") as ActivityFilter;
  if (!ACTIVITY_FILTERS.includes(filter)) throw new AppError("VALIDATION_FAILED", 422);
  const raw = q.get("cursor");
  let cursor: { at: string; id: number } | null = null;
  if (raw) {
    const m = raw.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_(-?\d{1,18})$/);   // negative ids: household-database rows (Phase 4.5 database mode)
    if (!m || Number.isNaN(Date.parse(m[1]!))) throw new AppError("VALIDATION_FAILED", 422);
    cursor = { at: m[1]!, id: Number(m[2]) };
  }
  return householdActivity(u, filter, cursor);
});
