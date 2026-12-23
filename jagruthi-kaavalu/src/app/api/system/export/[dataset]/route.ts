import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { fleetConnectivity, firmwareInventory, incidentAnalytics, notificationHealth, platformAudit, platformDevices, platformHouseholds } from "@/lib/server/platform";
import { parseRange } from "@/lib/domain/analytics";
import { toCsv, type Cell } from "@/lib/domain/csv";

const DATASETS = ["devices", "firmware", "incidents", "notifications", "coverage", "households"] as const;
const MAX_PAGES = 40;   // 40 x 25 = at most 1,000 devices or households per file

/** Aggregate platform CSV exports. System administrators only; validated period; bounded; spreadsheet
 *  formula injection neutralised (shared csv.ts); private, non-cacheable; every export audited.
 *  No names, emails, secrets or household sensor values. */
export const GET = route<z.ZodType<{ range: "24h" | "7d" | "30d" }>, { dataset: string }>(z.object({ range: z.enum(["24h", "7d", "30d"]).default("7d") }), async ({ range }, { params }) => {
  const u = await requireSystemAdmin();
  const ds = params.dataset as (typeof DATASETS)[number];
  if (!DATASETS.includes(ds)) throw new AppError("NOT_FOUND", 404);
  const pr = parseRange({ range });
  if (!pr.ok) throw new AppError(pr.error, 422);
  const r = pr.value;
  let header: string[] = []; let rows: Cell[][] = [];
  if (ds === "devices") {
    header = ["serial", "type", "state", "household_ref", "firmware", "registered_at", "last_contact", "connectivity", "mq6_last_reported", "mq2_last_reported", "dht22_last_reported"];
    for (let p = 1; p <= MAX_PAGES; p++) {
      const d = await platformDevices(u, { filter: "all", page: p });
      rows.push(...d.items.map((x) => [x.serial, x.kind, x.state, x.householdRef, x.firmware, x.registeredAt, x.lastContact, x.connectivity, x.sensors.mq6, x.sensors.mq2, x.sensors.dht] as Cell[]));
      if (p * 25 >= d.total) break;
    }
  } else if (ds === "households") {
    header = ["household_ref", "registered_on", "status", "demonstration", "members", "family_seats_used", "pending_invitations", "physical_device", "last_device_contact", "research_consent", "issues"];
    for (let p = 1; p <= MAX_PAGES; p++) {
      const d = await platformHouseholds(u, { page: p });
      rows.push(...d.items.map((x) => [x.ref, x.createdOn, x.status, x.demo, x.members, x.seatsUsed, x.pendingInvitations, x.device, x.lastContact, x.researchConsent, x.issues.join("|")] as Cell[]));
      if (p * 25 >= d.total) break;
    }
  } else if (ds === "firmware") {
    header = ["firmware", "type", "devices", "connected_now"];
    rows = (await firmwareInventory(u)).map((x) => [x.firmware ?? "unknown", x.kind, x.devices, x.connected]);
  } else if (ds === "incidents") {
    header = ["day_ist", "critical_real", "warning_real", "info_real"];
    const i = await incidentAnalytics(u, r);
    rows = i.daily.map((d) => [d.day, d.critical, d.warning, d.info]);
  } else if (ds === "notifications") {
    header = ["day_ist", "push_accepted", "push_failed", "push_not_attempted"];
    rows = (await notificationHealth(u, r)).daily.map((d) => [d.day, d.accepted, d.failed, d.skipped]);
  } else {
    header = ["day_ist", "measured_device_hours", "connected_device_hours", "monitored_device_hours", "pending_device_hours", "monitored_pct"];
    const c = await fleetConnectivity(u, r);
    rows = c.daily.map((d) => [d.day, d.measuredMs / 3_600_000, d.connectedMs / 3_600_000, d.monitoredMs / 3_600_000, d.pendingMs / 3_600_000, d.monitoredPct]);
  }
  await platformAudit(u.id, "platform.export", { dataset: ds, range, rows: rows.length, format: "csv" });
  const head = `# Jaagruthi Kaavalu platform export: ${ds}, ${r.from.toISOString()} to ${r.to.toISOString()}. Academic prototype; aggregate data.\n`;
  return new NextResponse(head + toCsv(header, rows), { headers: { "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="jk-platform-${ds}-${range}.csv"`, "cache-control": "private, no-store" } });
});
