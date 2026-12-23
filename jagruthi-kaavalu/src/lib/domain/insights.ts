/** Deterministic household insights: transparent rules over recorded data. No scores, no
 *  predictions, no "AI". Each insight states what was observed, the evidence, and a next step.
 *  Rule list and thresholds: docs/database/ANALYTICS_METRIC_DEFINITIONS.md §Insights. */

export type InsightInput = {
  source: "physical" | "practice";
  hasPhysical: boolean;
  hasVirtual: boolean;
  device: null | { kind: "physical" | "virtual"; online: boolean | null; lastSeenAt: string | null; sensorsValid: { mq6: boolean | null; mq2: boolean | null } };
  readings: number | null;            // readings in the period (null = no device)
  validGas: number | null;
  coverage: null | { monitoredPct: number | null; interruptions: number; longestGapMs: number | null };
  alerts: { active: number; total: number; possibleLeaks: number; unacknowledged: number | null };
  pushConfigured: boolean;
  membersWithoutPush: number;
  invitationsExpiringSoon: number;    // pending invitations expiring within 24 h
};

export type Insight = { id: string; level: "attention" | "info"; params: Record<string, string | number>; href: string };

export const INSIGHT_RULES = {
  interruptionsAtLeast: 3,
  monitoredBelowPct: 90,
  minReadingsForTrend: 12,
  leakWarningsAtLeast: 2,
} as const;

export function householdInsights(i: InsightInput): Insight[] {
  const out: Insight[] = [];
  const add = (id: string, level: Insight["level"], href: string, params: Insight["params"] = {}) => out.push({ id, level, href, params });

  if (!i.hasPhysical) add(i.hasVirtual ? "practiceOnly" : "noDevice", i.hasVirtual ? "info" : "attention", "/app/manage/device");

  if (i.source === "physical" && i.device?.kind === "physical") {
    if (!i.device.lastSeenAt) add("neverReported", "attention", "/app/manage/device");
    else {
      if (i.device.online === false) add("deviceOffline", "attention", "/app/manage/device", { since: i.device.lastSeenAt });
      if (i.device.sensorsValid.mq6 === false || i.device.sensorsValid.mq2 === false) add("sensorFault", "attention", "/app/manage/device");
      if ((i.readings ?? 0) > 0 && i.validGas === 0) add("noValidGas", "attention", "/app/manage/analytics");
      else if ((i.validGas ?? 0) > 0 && (i.validGas ?? 0) < INSIGHT_RULES.minReadingsForTrend) add("insufficientData", "info", "/app/manage/analytics", { n: i.validGas ?? 0 });
      if (i.coverage && i.coverage.interruptions >= INSIGHT_RULES.interruptionsAtLeast) {
        add("interruptions", "attention", "/app/manage/analytics", { n: i.coverage.interruptions, longestMin: Math.round((i.coverage.longestGapMs ?? 0) / 60000) });
      }
      if (i.coverage?.monitoredPct !== null && i.coverage?.monitoredPct !== undefined && i.coverage.monitoredPct < INSIGHT_RULES.monitoredBelowPct) {
        add("lowCoverage", "attention", "/app/manage/analytics", { pct: i.coverage.monitoredPct });
      }
    }
  }

  if (i.alerts.active > 0) add("activeAlerts", "attention", "/app/alerts", { n: i.alerts.active });
  if ((i.alerts.unacknowledged ?? 0) > 0) add("unacknowledged", "attention", "/app/manage/analytics", { n: i.alerts.unacknowledged ?? 0 });
  if (i.alerts.possibleLeaks >= INSIGHT_RULES.leakWarningsAtLeast) add("repeatedWarnings", "attention", "/app/manage/analytics", { n: i.alerts.possibleLeaks });

  if (!i.pushConfigured) add("pushNotConfigured", "info", "/app/manage/analytics");
  else if (i.membersWithoutPush > 0) add("membersWithoutPush", "info", "/app/manage/family", { n: i.membersWithoutPush });
  if (i.invitationsExpiringSoon > 0) add("invitationExpiring", "info", "/app/manage/family", { n: i.invitationsExpiringSoon });

  // attention first; stable order otherwise
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "attention" ? -1 : 1));
}
