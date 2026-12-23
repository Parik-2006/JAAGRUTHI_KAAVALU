import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { researchDataset } from "@/lib/server/platform";
import { parseRange } from "@/lib/domain/analytics";
import { toCsv } from "@/lib/domain/csv";

/** Pseudonymised hourly research dataset. Consent, demonstration and archive exclusions are
 *  applied by the database function at generation time; the export is recorded with its purpose. */
export const POST = route(z.object({ range: z.enum(["24h", "7d", "30d"]), purpose: z.string().trim().min(10).max(300) }), async ({ range, purpose }) => {
  const u = await requireSystemAdmin();
  const r = parseRange({ range });
  if (!r.ok) throw new AppError(r.error, 422);
  const rows = await researchDataset(u, r.value, purpose);
  const cols = ["device_key", "hour_start", "readings", "valid_gas", "mq6_min", "mq6_max", "mq6_avg", "mq2_min", "mq2_max", "mq2_avg",
    "t_min", "t_max", "t_avg", "h_min", "h_max", "h_avg", "connected_s", "monitored_s"] as const;
  const head = `# Jaagruthi Kaavalu research dataset (hourly summaries). Consenting, non-demonstration households only.\n`
    + `# Raw 12-bit ADC counts, not PPM. Device keys are random per export. Hour precision. Not anonymous: see docs/security/RESEARCH_DATA_PRIVACY.md\n`;
  const body = toCsv([...cols], rows.map((x) => cols.map((c) => (c === "hour_start" ? new Date(x[c] as string).toISOString() : (x[c] as string | number | null)))));
  return new NextResponse(head + body, { headers: { "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="jk-research-hourly-${range}.csv"`, "cache-control": "private, no-store" } });
});
