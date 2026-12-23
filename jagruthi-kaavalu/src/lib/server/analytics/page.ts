import "server-only";
import { parseRange, type RangeError } from "@/lib/domain/analytics";
import type { CurrentUser, Membership } from "../auth";
import { householdAnalytics, type DataSource, type HouseholdAnalytics } from "./service";

export type PageSearchParams = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/** Reads ?range=&from=&to=&source= for a management page. An invalid period is returned as an
 *  error code (the page shows an honest error state), never silently replaced by defaults. */
export async function analyticsFromSearchParams(user: CurrentUser & { membership: Membership }, sp: Awaited<PageSearchParams>, defaultRange = "7d"):
  Promise<{ ok: true; data: HouseholdAnalytics } | { ok: false; error: RangeError }> {
  const parsed = parseRange({ range: one(sp.range) ?? defaultRange, from: one(sp.from), to: one(sp.to) });
  if (!parsed.ok) return parsed;
  const src = one(sp.source);
  const source = src === "physical" || src === "practice" ? (src as DataSource) : undefined;
  return { ok: true, data: await householdAnalytics(user, parsed.value, source) };
}

/** Inputs for the deterministic insight rules, from the analytics payload and family data. */
export function insightInput(a: HouseholdAnalytics, invitations: { status: string; expiresAt: string }[], now = Date.now()): import("@/lib/domain/insights").InsightInput {
  const c = a.coverage && a.coverage.reason === null ? a.coverage : null;
  return {
    source: a.source, hasPhysical: a.available.physical, hasVirtual: a.available.practice,
    device: a.device ? { kind: a.device.kind, online: a.device.online, lastSeenAt: a.device.lastSeenAt,
      sensorsValid: { mq6: a.device.sensorsValid.mq6, mq2: a.device.sensorsValid.mq2 } } : null,
    readings: a.sensor.summary?.readings ?? null, validGas: a.sensor.summary?.validGas ?? null,
    coverage: c ? { monitoredPct: c.monitoredPct, interruptions: c.interruptions, longestGapMs: c.longestGapMs } : null,
    alerts: { active: a.household.activeNow, total: a.alerts.total, possibleLeaks: a.alerts.byType.POSSIBLE_LEAK ?? 0, unacknowledged: a.alerts.ack?.unacknowledged ?? null },
    pushConfigured: a.notifications.pushConfigured,
    membersWithoutPush: a.notifications.readiness.filter((r) => r.pushEnabled && r.subscriptions === 0).length,
    invitationsExpiringSoon: invitations.filter((i) => i.status === "pending" && Date.parse(i.expiresAt) - now < 24 * 3600_000 && Date.parse(i.expiresAt) > now).length,
  };
}
