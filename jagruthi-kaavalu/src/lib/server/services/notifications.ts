import "server-only";
import * as webpush from "web-push";
import type { Tx } from "../db";
import { asService } from "../db";
import { databaseTenancy, householdServiceTx } from "../tenancy/household";
import { notificationText } from "@/lib/i18n-server";
import { pushEndpointAllowed, classifyPushError, nextRetryAt, PUSH_MAX_ATTEMPTS, alertCategory } from "@/lib/domain/push";
import { isExperimentalOnly } from "@/lib/domain/experimental-detection";

let configured: boolean | null = null;
/** Whether Web Push (VAPID keys) is configured on this server. The private key never leaves the server. */
export function pushReady() {
  if (configured !== null) return configured;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  configured = !!(pub && priv);
  if (configured) webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@example.com", pub!, priv!);
  return configured;
}

type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushSender = (sub: Sub, payload: string, opts: { TTL: number; urgency: "high" | "normal" }) => Promise<unknown>;
let sender: PushSender = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
let readyOverride: boolean | null = null;
/** Test seam: replaces the network sender (and optionally the configuration check). Automated tests never
 *  contact a real push service. Returns a restore function. */
export function setPushSenderForTests(fn: PushSender, ready = true) {
  const prev = sender, prevReady = readyOverride;
  sender = fn; readyOverride = ready;
  return () => { sender = prev; readyOverride = prevReady; };
}
const isReady = () => readyOverride ?? pushReady();

type Target = { user_id: string; locale: "en" | "kn" | "hi" };
type Alert = { householdId: string; alertId: string; type: string; isSimulation: boolean; experimental?: boolean };

/**
 * Fans an alert out to the household's CURRENT members (control plane): an in-app record for everyone
 * and, where allowed, one Web Push attempt per person. Outcomes are recorded per person in
 * notification_logs (household data):
 *   sent     = ACCEPTED by the push service (not proof that a phone displayed it or anyone saw it)
 *   queued   = a transient failure; retried at most PUSH_MAX_ATTEMPTS times in total (processPushRetries)
 *   failed   = rejected, or retries exhausted, or every subscription expired
 *   skipped  = not attempted, with the reason in `detail`
 * One push row per (alert, person) (unique), so a repeated call cannot send twice.
 * Practice (simulation) incidents are never pushed: they are recorded in-app only.
 */
export async function notifyAlert(opts: Alert & { onlyUserId?: string; simulate?: "denied" | "failed" }) {
  const targets = await asService((tx) => tx<Target[]>`
    select m.user_id, p.locale from public.household_members m join public.profiles p on p.id = m.user_id
    where m.household_id = ${opts.householdId}`);
  for (const t of targets) {
    await logOnce(opts, t.user_id, "in_app", "sent");
    if (opts.isSimulation) {
      // Engineering-console failure demonstrations keep their recorded outcome for the session owner.
      if (opts.simulate && (!opts.onlyUserId || t.user_id === opts.onlyUserId)) {
        await logOnce(opts, t.user_id, "push", opts.simulate === "denied" ? "skipped" : "failed", opts.simulate === "denied" ? "simulated: permission denied" : "simulated: push service error");
      } else await logOnce(opts, t.user_id, "push", "skipped", "practice: not pushed");
      continue;
    }
    const skip = await skipReason(t.user_id, opts.type);
    if (skip) { await logOnce(opts, t.user_id, "push", "skipped", skip); continue; }
    const id = await logOnce(opts, t.user_id, "push", "queued", null);
    if (id === null) continue;                 // already attempted for this alert and person: no duplicate
    await attempt(opts, t, id, 0);
  }
}

async function skipReason(userId: string, type: string): Promise<string | null> {
  const [pref] = await asService((tx) => tx`select notify_push, notify_info, notify_connectivity from public.user_preferences where user_id = ${userId}`);
  if (pref && !pref.notify_push) return "disabled by user";
  const cat = alertCategory(type);
  if (cat === "connectivity" && pref && pref.notify_connectivity === false) return "category disabled: connectivity";
  if (cat === "info" && pref && pref.notify_info === false) return "category disabled: informational";
  if (!isReady()) return "push not configured";
  return null;
}

/** One delivery attempt to all of a person's live subscriptions; records the outcome on log row `id`. */
async function attempt(a: Alert, t: Target, logId: number, prevAttempts: number) {
  const subs = await asService((tx) => tx`select id, endpoint, p256dh, auth_key from public.notification_subscriptions
    where user_id = ${t.user_id} and revoked_at is null`);
  const usable = subs.filter((s) => pushEndpointAllowed(s.endpoint as string));
  if (!usable.length) return finish(a, logId, "skipped", prevAttempts, subs.length ? "no allowed subscription" : "no subscription");
  // experimental-only incidents keep their provisional wording on the lock screen too
  const text = notificationText(t.locale, a.experimental && a.type === "POSSIBLE_LEAK" ? "POSSIBLE_LEAK_EXPERIMENTAL" : a.type, false);
  // Lock-screen text: generic alert wording only (no household name, no readings, no device identifiers).
  const payload = JSON.stringify({ ...text, url: `/app/alerts/${a.alertId}`, tag: a.alertId });
  const urgency = alertCategory(a.type) === "critical" ? "high" : "normal";
  let accepted = false, transient = false, lastErr = "";
  for (const s of usable) {
    try {
      await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } }, payload, { TTL: 600, urgency });
      accepted = true;
      await asService((tx) => tx`update public.notification_subscriptions set last_success_at = now(), failure_count = 0 where id = ${s.id}`);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      const kind = classifyPushError(code);
      lastErr = kind === "expired" ? "subscription expired" : `push error ${code ?? "network"}`;
      if (kind === "transient") transient = true;
      await asService((tx) => tx`update public.notification_subscriptions
        set failure_count = failure_count + 1,
            revoked_at = case when ${kind === "expired"} or failure_count + 1 >= 5 then now() else revoked_at end
        where id = ${s.id}`);
    }
  }
  const attempts = prevAttempts + 1;
  if (accepted) return finish(a, logId, "sent", attempts, null);
  if (transient && attempts < PUSH_MAX_ATTEMPTS) return finish(a, logId, "queued", attempts, lastErr, nextRetryAt(attempts, new Date()));
  return finish(a, logId, "failed", attempts, lastErr);
}

async function finish(a: Alert, id: number, status: string, attempts: number, detail: string | null, next: Date | null = null) {
  await householdServiceTx(a.householdId, (tx) => tx`update public.notification_logs set status = ${status}, detail = ${detail},
    attempts = ${attempts}, last_attempt_at = case when ${attempts} > 0 then now() else last_attempt_at end, next_attempt_at = ${next}
    where id = ${id}`);
}

/** Inserts a log row unless one exists for (alert, person, channel). Returns the new id, or null. */
async function logOnce(o: Alert, userId: string, channel: string, status: string, detail?: string | null): Promise<number | null> {
  // Phase 4.5: delivery logs are household data (the household database in database mode); push
  // subscriptions and preferences are per person and stay in the control plane.
  const [r] = await householdServiceTx(o.householdId, (tx) => tx`insert into public.notification_logs (household_id, user_id, alert_id, channel, status, detail)
    values (${o.householdId}, ${userId}, ${o.alertId}, ${channel}, ${status}, ${detail ?? null})
    on conflict (alert_id, user_id, channel) do nothing returning id`);
  return r ? Number(r.id) : null;
}

/**
 * Bounded retry of transiently failed pushes for one household. Before each retry the recipient's
 * CURRENT membership and preferences are re-checked (a removed member or a resolved incident gets
 * nothing more). Returns the number of rows processed.
 */
export async function processPushRetriesFor(householdId: string, limit = 50) {
  const due = await householdServiceTx(householdId, (tx) => tx`select l.id, l.user_id::text, l.alert_id::text, l.attempts, a.type, a.status as alert_status, a.is_simulation, a.details
      from public.notification_logs l join public.alert_events a on a.id = l.alert_id
     where l.household_id = ${householdId} and l.channel = 'push' and l.status = 'queued' and l.next_attempt_at is not null
       and l.next_attempt_at <= now() order by l.next_attempt_at limit ${limit}`);
  let n = 0;
  for (const r of due) {
    n++;
    const a: Alert = { householdId, alertId: r.alert_id as string, type: r.type as string, isSimulation: r.is_simulation as boolean,
      experimental: isExperimentalOnly(r.details) };
    if (r.alert_status !== "active") { await finish(a, Number(r.id), "skipped", r.attempts, "incident resolved before retry"); continue; }
    const [m] = await asService((tx) => tx`select p.locale from public.household_members hm join public.profiles p on p.id = hm.user_id
      where hm.household_id = ${householdId} and hm.user_id = ${r.user_id}`);
    if (!m) { await finish(a, Number(r.id), "skipped", r.attempts, "recipient no longer a member"); continue; }
    const skip = await skipReason(r.user_id as string, a.type);
    if (skip) { await finish(a, Number(r.id), "skipped", r.attempts, skip); continue; }
    await attempt(a, { user_id: r.user_id as string, locale: m.locale as Target["locale"] }, Number(r.id), r.attempts as number);
  }
  return n;
}

/** All households with due retries: shared mode reads the shared table; database mode visits ready
 *  household databases (bounded by the router's pool limits; an unavailable household is skipped). */
export async function processPushRetries() {
  let households: string[];
  if (databaseTenancy()) {
    households = (await asService((tx) => tx`select household_id::text from public.tenant_databases where status = 'ready'`)).map((r) => r.household_id as string);
  } else {
    households = (await asService((tx) => tx`select distinct household_id::text from public.notification_logs
      where channel = 'push' and status = 'queued' and next_attempt_at is not null and next_attempt_at <= now() and household_id is not null`)).map((r) => r.household_id as string);
  }
  let n = 0;
  for (const h of households) { try { n += await processPushRetriesFor(h); } catch { /* household unavailable: next pass */ } }
  return n;
}

/** A user-initiated, labelled test push to the requesting person's own subscriptions only. */
export async function sendTestPush(userId: string, locale: "en" | "kn" | "hi") {
  if (!isReady()) return { configured: false as const, accepted: 0, failed: 0, subscriptions: 0 };
  const subs = await asService((tx) => tx`select id, endpoint, p256dh, auth_key from public.notification_subscriptions where user_id = ${userId} and revoked_at is null`);
  const t = notificationText(locale, "TEST", false);
  let accepted = 0, failed = 0;
  for (const s of subs.filter((x) => pushEndpointAllowed(x.endpoint as string))) {
    try { await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } }, JSON.stringify({ ...t, url: "/app/profile", tag: "jk-test" }), { TTL: 60, urgency: "normal" }); accepted++; }
    catch (e) {
      failed++;
      if (classifyPushError((e as { statusCode?: number }).statusCode) === "expired") await asService((tx) => tx`update public.notification_subscriptions set revoked_at = now() where id = ${s.id}`);
    }
  }
  return { configured: true as const, accepted, failed, subscriptions: subs.length };
}

export async function saveSubscription(tx: Tx, userId: string, sub: { endpoint: string; p256dh: string; auth: string; ua?: string }) {
  await tx`insert into public.notification_subscriptions (user_id, endpoint, p256dh, auth_key, user_agent)
    values (${userId}, ${sub.endpoint}, ${sub.p256dh}, ${sub.auth}, ${sub.ua ?? null})
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth_key = excluded.auth_key,
      revoked_at = null, failure_count = 0`;
}

/** Push readiness of one person, without endpoints or keys. */
export async function myPushState(userId: string, endpoint?: string) {
  const subs = await asService((tx) => tx`select endpoint, last_success_at, failure_count, created_at from public.notification_subscriptions
    where user_id = ${userId} and revoked_at is null`);
  const latest = subs.map((s) => s.last_success_at as Date | null).filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null;
  return {
    configured: isReady(),
    activeSubscriptions: subs.length,
    thisBrowserRegistered: endpoint ? subs.some((s) => s.endpoint === endpoint) : null,
    lastAcceptedAt: latest ? latest.toISOString() : null,
  };
}
