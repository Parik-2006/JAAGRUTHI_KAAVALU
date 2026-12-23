import { route } from "@/lib/server/api";
import { requireHouseholdAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { istDate, parseRange } from "@/lib/domain/analytics";
import { buildExport, EXPORT_DATASETS, type ExportDataset } from "@/lib/server/analytics/exports";
import { rateLimit } from "@/lib/server/ratelimit";
import { asService } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** CSV export of one dataset for the caller's own household and period (administrators only).
 *  Private, never cached, attachment download; audited (dataset and row count only). */
export const GET = route<undefined, { dataset: string }>(undefined, async (_i, { req, params }) => {
  const u = await requireHouseholdAdmin();
  if (!EXPORT_DATASETS.includes(params.dataset as ExportDataset)) throw new AppError("NOT_FOUND", 404);
  await rateLimit(`export:${u.id}`, 30, 3600);
  const q = req.nextUrl.searchParams;
  const parsed = parseRange({ range: q.get("range"), from: q.get("from"), to: q.get("to") });
  if (!parsed.ok) throw new AppError(parsed.error, 422);
  const { csv, rows } = await buildExport(u, params.dataset as ExportDataset, parsed.value);
  // export is a household administration event (no data or filters beyond these are recorded)
  await asService((tx) => tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
    values (${u.id}, 'user', ${u.membership.householdId}, 'household.export', 'dataset', ${params.dataset}, ${tx.json({ rows })})`).catch(() => {});
  const name = `jagruthi-kaavalu_${params.dataset}_${istDate(parsed.value.from)}_${istDate(new Date(parsed.value.to.getTime() - 1))}.csv`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
