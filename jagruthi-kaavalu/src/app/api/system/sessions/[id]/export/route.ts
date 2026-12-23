import { NextResponse, type NextRequest } from "next/server";
import { requireSystemAdmin } from "@/lib/server/auth";
import { asService, asUser } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { csvCell as sharedCell, type Cell } from "@/lib/domain/csv";

const COLS = ["sampled_at", "sequence_number", "mq6_adc", "mq2_adc", "temperature_celsius", "humidity_percent", "ir_detected",
  "mq6_baseline", "mq2_baseline", "mq6_threshold", "mq2_threshold", "mq6_valid", "mq2_valid", "dht22_valid", "sensor_uptime_s",
  "firmware_version", "data_source", "quality_flags", "label"] as const;

// Phase 4: the shared, hardened escaping (formula triggers after whitespace, full-width forms, ...)
const csvCell = (v: unknown) => sharedCell(Array.isArray(v) ? v.join("|") : (v as Cell));

/** Anonymised CSV: no household, user or device identifiers beyond a session-local device label. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const u = await requireSystemAdmin();
    const { id } = await ctx.params;
    // Phase 4: default-deny research consent. A lab session whose readings belong to a household is
    // exported only while that household's research consent is on and it is not a demonstration or archived.
    const [c] = await asService((tx) => tx`select count(*)::int n from public.sensor_readings r
      left join public.households h on h.id = r.household_id
      where r.session_id = ${id} and r.household_id is not null
        and not coalesce(h.research_consent and h.archived_at is null and not h.is_demonstration, false)`);
    if (c && c.n > 0) throw new AppError("RESEARCH_CONSENT_REQUIRED", 403);
    const rows = await asUser(u.id, (tx) => tx`
      select r.*, (select l.label from public.experiment_labels l where l.session_id = r.session_id and r.sampled_at between l.starts_at and l.ends_at limit 1) as label
      from public.sensor_readings r where r.session_id = ${id} order by r.sampled_at limit 200000`);
    const header = `# Jagruthi Kaavalu research export. Raw 12-bit ADC counts, not PPM. Thresholds are experimental.\n${COLS.join(",")}\n`;
    const body = rows.map((r) => COLS.map((c) => csvCell(r[c])).join(",")).join("\n");
    await asService((tx) => tx`insert into public.research_exports (requested_by, session_id, row_count) values (${u.id}, ${id}, ${rows.length})`);
    return new NextResponse(header + body + "\n", { headers: {
      "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="jk-session-${id.slice(0, 8)}.csv"`, "cache-control": "private, no-store" } });
  } catch (e) {
    const status = e instanceof AppError ? e.status : 500;
    return NextResponse.json({ ok: false, error: { code: e instanceof AppError ? e.code : "INTERNAL_ERROR" } }, { status });
  }
}
