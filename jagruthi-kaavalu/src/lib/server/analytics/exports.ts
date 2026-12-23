import "server-only";
import { householdTx } from "../tenancy/household";
import type { CurrentUser, Membership } from "../auth";
import { alertProvenance, istDate, type AnalyticsRange } from "@/lib/domain/analytics";
import { toCsv, type Cell } from "@/lib/domain/csv";
import { AppError } from "../errors";
import * as repo from "./repository";
import { householdAnalytics, skipReason } from "./service";

type Admin = CurrentUser & { membership: Membership };
export const EXPORT_DATASETS = ["readings", "alerts", "availability", "notifications", "commands", "activity"] as const;
export type ExportDataset = (typeof EXPORT_DATASETS)[number];
/** Hard cap per export; larger periods must be exported in parts. */
export const MAX_EXPORT_ROWS = 50_000;

/** Builds one CSV for the caller's own household and period. Household-scoped through the
 *  membership and RLS (asUser); no device secrets, tokens, subscription endpoints or raw
 *  provider messages; member names only where the dashboard already shows them. */
export async function buildExport(user: Admin, dataset: ExportDataset, range: AnalyticsRange): Promise<{ csv: string; rows: number }> {
  const hid = user.membership.householdId;
  if (dataset === "availability") {
    const a = await householdAnalytics(user, range, "physical");
    const c = a.coverage && a.coverage.reason === null ? a.coverage : null;
    const rows: Cell[][] = (c?.daily ?? []).map((d) => [istDate(new Date(d.day)), d.totalMs / 1000, d.connectedMs / 1000, d.monitoredMs / 1000, d.pct]);
    return { csv: toCsv(["date_ist", "measured_seconds", "connected_seconds", "monitored_seconds", "monitored_percent"], rows), rows: rows.length };
  }
  return householdTx(user, async (tx) => {
    if (dataset === "readings") {
      const rows = await tx`select r.sampled_at, d.kind, r.data_source, r.mq6_adc, r.mq2_adc, r.mq6_valid, r.mq2_valid,
          r.temperature_celsius::float t, r.humidity_percent::float h, r.dht22_valid, r.mq6_threshold, r.mq2_threshold
        from public.sensor_readings r join public.devices d on d.id = r.device_id
        where r.household_id = ${hid} and r.sampled_at >= ${range.from} and r.sampled_at < ${range.to}
        order by r.sampled_at limit ${MAX_EXPORT_ROWS + 1}`;
      if (rows.length > MAX_EXPORT_ROWS) throw new AppError("EXPORT_TOO_LARGE", 413);
      return { rows: rows.length, csv: toCsv(
        ["sampled_at_utc", "device_kind", "data_source", "mq6_raw_adc_0_4095", "mq2_raw_adc_0_4095", "mq6_valid", "mq2_valid",
         "temperature_celsius", "humidity_percent", "dht22_valid", "mq6_device_threshold_adc", "mq2_device_threshold_adc"],
        rows.map((r) => [r.sampled_at, r.kind, r.data_source, r.mq6_adc, r.mq2_adc, r.mq6_valid, r.mq2_valid, r.t, r.h, r.dht22_valid, r.mq6_threshold, r.mq2_threshold])) };
    }
    if (dataset === "alerts") {
      const rows = await repo.alertsInRange(tx, hid, range);
      return { rows: rows.length, csv: toCsv(
        ["started_at_utc", "resolved_at_utc", "type", "severity", "status", "provenance", "device_kind", "first_acknowledged_at_utc", "acknowledgement_count"],
        rows.map((a) => [a.startedAt, a.resolvedAt, a.type, a.severity, a.status,
          alertProvenance({ isSimulation: a.isSimulation, details: { software_simulation: a.softwareTest } }), a.deviceKind, a.firstAckAt, a.ackCount])) };
    }
    if (dataset === "notifications") {
      const rows = await tx`select a.started_at, a.type, a.is_simulation, coalesce((a.details ->> 'software_simulation')::boolean, false) sw,
          l.channel, l.status, coalesce(l.detail, '') detail, l.created_at
        from public.notification_logs l join public.alert_events a on a.id = l.alert_id
        where l.household_id = ${hid} and a.household_id = ${hid} and a.started_at >= ${range.from} and a.started_at < ${range.to}
        order by l.created_at limit ${MAX_EXPORT_ROWS + 1}`;
      if (rows.length > MAX_EXPORT_ROWS) throw new AppError("EXPORT_TOO_LARGE", 413);
      return { rows: rows.length, csv: toCsv(
        ["logged_at_utc", "alert_started_at_utc", "alert_type", "alert_provenance", "channel", "outcome", "reason"],
        rows.map((r) => [r.created_at, r.started_at, r.type, alertProvenance({ isSimulation: r.is_simulation, details: { software_simulation: r.sw } }),
          r.channel, r.status === "sent" && r.channel === "push" ? "accepted_by_push_service" : r.status,
          r.status === "failed" ? "provider_error" : r.status === "skipped" ? skipReason(r.detail) : ""])) };
    }
    if (dataset === "commands") {
      const [real, sim] = await Promise.all([repo.commandsInRange(tx, hid, range, false, 5000), repo.commandsInRange(tx, hid, range, true, 5000)]);
      const rows = [...real, ...sim].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
      return { rows: rows.length, csv: toCsv(
        ["requested_at_utc", "source", "status", "delivered_at_utc", "executed_at_utc", "finished_at_utc", "failure_reason", "linked_alert_type",
         "last_device_report", "device_report_accepted"],
        rows.map((c) => [c.requestedAt, c.isSimulation ? "simulation" : "physical_device", c.status, c.deliveredAt, c.executedAt, c.finishedAt,
          c.failureReason, c.alertType, c.lastAck?.reportedStatus ?? null, c.lastAck?.accepted ?? null])) };
    }
    // activity: walk the keyset pages, bounded
    const out: Cell[][] = [];
    let cursor: { at: string; id: number } | null = null;
    do {
      const page = await repo.activityPage(tx, hid, "all", cursor, 500);
      for (const a of page.items) if (a.at >= range.from.toISOString() && a.at < range.to.toISOString())
        out.push([a.at, a.action, a.outcome, a.byDevice ? "device" : a.bySystem ? "system" : a.actor ?? "former member"]);
      cursor = page.next && page.items.at(-1)!.at >= range.from.toISOString() ? page.next : null;
      if (out.length > MAX_EXPORT_ROWS) throw new AppError("EXPORT_TOO_LARGE", 413);
    } while (cursor);
    return { rows: out.length, csv: toCsv(["at_utc", "event", "outcome", "actor"], out) };
  });
}
