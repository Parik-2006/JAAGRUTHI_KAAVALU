import { route } from "@/lib/server/api";
import { requireHouseholdAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { parseRange } from "@/lib/domain/analytics";
import { householdAnalytics, type DataSource } from "@/lib/server/analytics/service";
import { rateLimit } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";

/** Household analytics for the caller's own household (administrators only).
 *  ?range=24h|7d|30d|custom&from=YYYY-MM-DD&to=YYYY-MM-DD&source=physical|practice
 *  Authority is checked before the query is parsed, so non-administrators always get 403. */
export const GET = route(undefined, async (_i, { req }) => {
  const u = await requireHouseholdAdmin();
  await rateLimit(`analytics:${u.id}`, 120, 60);
  const q = req.nextUrl.searchParams;
  const parsed = parseRange({ range: q.get("range"), from: q.get("from"), to: q.get("to") });
  if (!parsed.ok) throw new AppError(parsed.error, 422);
  const src = q.get("source");
  if (src !== null && src !== "physical" && src !== "practice") throw new AppError("VALIDATION_FAILED", 422);
  return householdAnalytics(u, parsed.value, (src as DataSource | null) ?? undefined);
});
