/** Explainable, rule-based next steps for household members. Pure and deterministic: no ML, no external
 *  AI, no scores or probabilities. Each rule fires only on a recorded fact passed in here, and states
 *  that fact. Rules and their evidence: docs/architecture/HOUSEHOLD_STATUS_ENGINE.md §Recommendations.
 *  Unit-tested in tests/unit/phase5-domain.test.ts. */
import type { Evaluation } from "./household-status";

export type RecPriority = "urgent" | "high" | "normal" | "low";
export type RecId =
  | "urgent_incident" | "shutoff_not_completed" | "cannot_refresh" | "household_db_unavailable"
  | "no_device" | "device_offline" | "no_valid_readings" | "sensor_fault" | "warming_up" | "valve_stale"
  | "push_unconfigured" | "browser_notifications_off" | "members_without_push" | "repeated_interruptions"
  | "checklist_incomplete" | "no_practice";

export type Recommendation = { id: RecId; priority: RecPriority; href: string | null; values?: Record<string, number> };

export type RecInput = {
  evaluation: Evaluation;
  isAdmin: boolean;
  /** Push readiness of THIS browser; null = not yet known (do not recommend anything about it). */
  push: null | { serverConfigured: boolean; browserSupported: boolean; permission: "default" | "granted" | "denied" | "unsupported"; subscribedHere: boolean };
  /** Counts from household_readiness(); null when not loaded. */
  readiness: null | { members: number; membersWithPush: number; offlineAlerts7d: number };
  checklist: null | { done: number; total: number };
  practisedByMe: boolean | null;
};

const ORDER: Record<RecPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function recommend(i: RecInput, max = 4): Recommendation[] {
  const e = i.evaluation;
  const out: Recommendation[] = [];
  const add = (r: Recommendation) => { if (!out.some((x) => x.id === r.id)) out.push(r); };

  if (e.genuineUrgent) add({ id: "urgent_incident", priority: "urgent", href: "/app/help#leak-h" });
  if (e.valve === "failed" || e.valve === "expired" || e.valve === "unconfirmed") add({ id: "shutoff_not_completed", priority: e.genuineUrgent ? "urgent" : "high", href: "/app/help#leak-h" });
  if (e.application === "tenant_unavailable") add({ id: "household_db_unavailable", priority: "high", href: null });
  else if (e.application !== "online" && e.application !== "session_expired" && e.application !== "access_revoked") add({ id: "cannot_refresh", priority: "high", href: "/offline" });

  // While a genuine incident is unresolved only safety-relevant items are shown: routine set-up
  // suggestions must not compete with emergency guidance.
  if (!e.genuineUrgent && e.application === "online") {
    switch (e.monitoring) {
      case "not_configured": add({ id: "no_device", priority: "high", href: i.isAdmin ? "/app/manage/device" : null }); break;
      case "offline": add({ id: "device_offline", priority: "high", href: "/app/help" }); break;
      case "unavailable": if (e.provenance !== "practice") add({ id: "no_valid_readings", priority: "high", href: "/app/help" }); break;
      case "invalid_sensor": add({ id: "sensor_fault", priority: "high", href: i.isAdmin ? "/app/manage/device" : "/app/help" }); break;
      case "warming_up": add({ id: "warming_up", priority: "low", href: null }); break;
    }
    if (e.valve === "stale") add({ id: "valve_stale", priority: "normal", href: "/app/help" });
    if (i.push) {
      if (!i.push.serverConfigured) add({ id: "push_unconfigured", priority: "normal", href: "/app/profile#notif-h" });
      else if (i.push.browserSupported && !i.push.subscribedHere) add({ id: "browser_notifications_off", priority: "normal", href: "/app/profile#notif-h" });
    }
    if (i.readiness) {
      const missing = i.readiness.members - i.readiness.membersWithPush;
      if (i.push?.serverConfigured && missing > 0) add({ id: "members_without_push", priority: "low", href: i.isAdmin ? "/app/manage/family" : null, values: { count: missing } });
      if (i.readiness.offlineAlerts7d >= 3) add({ id: "repeated_interruptions", priority: "normal", href: i.isAdmin ? "/app/manage/analytics" : "/app/history", values: { count: i.readiness.offlineAlerts7d } });
    }
    if (i.checklist && i.checklist.done < i.checklist.total) add({ id: "checklist_incomplete", priority: "low", href: "/app/help#checklist-h", values: { done: i.checklist.done, total: i.checklist.total } });
    if (i.practisedByMe === false) add({ id: "no_practice", priority: "low", href: "/app/practice" });
  }
  return out.sort((a, b) => ORDER[a.priority] - ORDER[b.priority]).slice(0, max);
}
