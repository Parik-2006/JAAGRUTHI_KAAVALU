import "server-only";
/* Phase 5: family incident coordination, incident detail timelines and household readiness.
 *
 * Household data (incidents, acknowledgements, responses, commands, notification logs) is read through
 * householdTx: the caller's own household, shared database or household database (Phase 4.5), with
 * membership re-checked and RLS applied. People (names, push subscriptions, checklist/practice progress)
 * are control-plane facts read with the member's own identity (asUser). Nothing is joined across
 * databases in SQL. */
import { asUser } from "../db";
import { householdTx } from "../tenancy/household";
import { memberNames } from "../tenancy/views";
import type { CurrentUser, Membership } from "../auth";
import { AppError, fromDbError } from "../errors";
import { CHECKLIST_KEYS } from "@/lib/domain/preparedness";
import { pushReady } from "./notifications";
import { isExperimentalOnly } from "@/lib/domain/experimental-detection";

type Member = CurrentUser & { membership: Membership };
export type ResponseStatus = "acknowledged" | "outside" | "needs_assistance";

/** Records "I have seen this" and optionally a SELF-REPORTED status. Re-checked in the database:
 *  member of the incident's household, incident still active. Same status twice is not stored twice. */
export async function recordResponse(user: Member, alertId: string, status: ResponseStatus) {
  try {
    const [r] = await householdTx(user, (tx) => tx`select public.record_incident_response(${alertId}, ${status}) as r`);
    return { result: r!.r as "recorded" | "unchanged" };
  } catch (e) {
    const err = fromDbError(e);
    if (err) throw err;
    throw e;
  }
}

export type TimelineEvent = {
  at: string;
  kind: "started" | "resolved" | "device_lost" | "device_back" | "notified_in_app" | "push" | "acknowledged" | "response"
    | "command_requested" | "command_delivered" | "command_reported" | "command_failed" | "command_expired" | "command_unconfirmed";
  who?: string | null;     // display name, or "" for a former member; null for system/device events
  status?: string;         // response status, push status, command failure reason
  count?: number;          // grouped notification records
  observed: true;          // every event is a stored record; nothing is reconstructed
};

const UUID = /^[0-9a-f-]{36}$/;

/** One incident with its recorded timeline. 404 when it is not this household's (RLS hides it). */
export async function incidentDetail(user: Member, alertId: string) {
  if (!UUID.test(alertId)) throw new AppError("NOT_FOUND", 404);
  const isAdmin = user.membership.role === "admin";
  const data = await householdTx(user, async (tx) => {
    const [a] = await tx`select a.id, a.type, a.severity, a.status, a.is_simulation, a.started_at, a.resolved_at, a.details, a.device_id, d.name device_name, d.kind device_kind
      from public.alert_events a join public.devices d on d.id = a.device_id where a.id = ${alertId} and a.household_id = ${user.membership.householdId}`;
    if (!a) return null;
    const end = a.resolved_at ?? new Date();
    const acks = await tx`select user_id::text, acknowledged_at from public.alert_acknowledgements where alert_id = ${alertId} order by acknowledged_at`;
    const responses = await tx`select user_id::text, status, created_at from public.incident_responses where alert_id = ${alertId} order by created_at, id`;
    const commands = await tx`select id, status, is_simulation, requested_at, delivered_at, executed_at, finished_at, failure_reason, requested_by::text
      from public.device_commands where device_id = ${a.device_id}
        and (alert_id = ${alertId} or (requested_at >= ${a.started_at} and requested_at <= ${end}))
      order by requested_at limit 10`;
    const offline = a.type === "DEVICE_OFFLINE" ? [] : await tx`select started_at, resolved_at from public.alert_events
      where device_id = ${a.device_id} and type = 'DEVICE_OFFLINE' and started_at <= ${end} and coalesce(resolved_at, now()) >= ${a.started_at}
      order by started_at limit 10`;
    // RLS: members see their own notification records; administrators see the household's.
    const notifs = await tx`select channel, status, count(*)::int n, min(created_at) first_at, max(coalesce(last_attempt_at, created_at)) last_at,
        bool_or(user_id = ${user.id}) mine
      from public.notification_logs where alert_id = ${alertId} group by channel, status order by min(created_at)`;
    return { a, acks, responses, commands, offline, notifs };
  });
  if (!data) throw new AppError("NOT_FOUND", 404);
  const { a, acks, responses, commands, offline, notifs } = data;
  const people = [...new Set([...acks, ...responses].map((r) => r.user_id as string).concat(commands.map((c) => c.requested_by as string)).filter((x) => x && UUID.test(x)))];
  const names = await memberNames(user, people);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? "") : null);
  const t = (v: unknown) => new Date(v as string).toISOString();
  const ev: TimelineEvent[] = [{ at: t(a.started_at), kind: "started", observed: true }];
  for (const o of offline) {
    ev.push({ at: t(o.started_at), kind: "device_lost", observed: true });
    if (o.resolved_at) ev.push({ at: t(o.resolved_at), kind: "device_back", observed: true });
  }
  for (const n of notifs) {
    if (n.channel === "in_app") ev.push({ at: t(n.first_at), kind: "notified_in_app", count: n.n, observed: true });
    else if (n.channel === "push") ev.push({ at: t(n.last_at), kind: "push", status: n.status as string, count: n.n, observed: true });
  }
  for (const k of acks) ev.push({ at: t(k.acknowledged_at), kind: "acknowledged", who: nameOf(k.user_id), observed: true });
  for (const r of responses) ev.push({ at: t(r.created_at), kind: "response", who: nameOf(r.user_id), status: r.status as string, observed: true });
  for (const c of commands) {
    ev.push({ at: t(c.requested_at), kind: "command_requested", who: nameOf(c.requested_by), observed: true });
    if (c.delivered_at) ev.push({ at: t(c.delivered_at), kind: "command_delivered", observed: true });
    if (c.executed_at) ev.push({ at: t(c.executed_at), kind: "command_reported", observed: true });
    if (c.status === "FAILED" && c.finished_at) ev.push({ at: t(c.finished_at), kind: "command_failed", status: c.failure_reason ?? undefined, observed: true });
    if (c.status === "EXPIRED" && c.finished_at) ev.push({ at: t(c.finished_at), kind: "command_expired", observed: true });
    if (c.status === "UNCONFIRMED") ev.push({ at: t(c.delivered_at ?? c.requested_at), kind: "command_unconfirmed", observed: true });
  }
  if (a.resolved_at) ev.push({ at: t(a.resolved_at), kind: "resolved", observed: true });
  ev.sort((x, y) => x.at.localeCompare(y.at));

  // Current self-reported status per member (latest row), for the coordination summary.
  const latest = new Map<string, string>();
  for (const r of responses) latest.set(r.user_id as string, r.status as string);
  const ackSet = new Set(acks.map((k) => k.user_id as string));
  const members = await householdMembersLite(user);
  const family = members.map((m) => ({ name: m.name, me: m.id === user.id,
    status: (latest.get(m.id) ?? (ackSet.has(m.id) ? "acknowledged" : "none")) as "none" | "acknowledged" | "outside" | "needs_assistance" }));
  return {
    incident: { id: a.id as string, type: a.type as string, severity: a.severity as string, status: a.status as string, isSimulation: a.is_simulation as boolean,
      software: !!a.details?.software_simulation, experimental: isExperimentalOnly(a.details), startedAt: t(a.started_at), resolvedAt: a.resolved_at ? t(a.resolved_at) : null,
      deviceName: a.device_name as string, deviceKind: a.device_kind as "physical" | "virtual" },
    timeline: ev,
    family,
    firstAckAt: acks[0] ? t(acks[0].acknowledged_at) : null,
    notificationScope: isAdmin ? "household" as const : "mine" as const,
  };
}

/** Current household members (control plane), names only. */
async function householdMembersLite(user: Member) {
  const rows = await asUser(user.id, (tx) => tx`select m.user_id::text id, coalesce(nullif(p.display_name, ''), split_part(p.email::text, '@', 1)) as name
    from public.household_members m join public.profiles p on p.id = m.user_id
    where m.household_id = ${user.membership.householdId} order by (m.role = 'admin') desc, m.joined_at`);
  return rows.map((r) => ({ id: r.id as string, name: r.name as string }));
}

/** Readiness counts for Home, Profile and the administrator overview. Counts only. */
export async function householdReadiness(user: Member) {
  const hid = user.membership.householdId;
  const [[r], progress, [off]] = await Promise.all([
    asUser(user.id, (tx) => tx`select * from public.household_readiness(${hid}, ${CHECKLIST_KEYS.length})`),
    asUser(user.id, (tx) => tx`select tour_key from public.tutorial_progress where user_id = ${user.id} and completed_at is not null
      and (tour_key like 'checklist.%' or tour_key like 'practice.%')`),
    householdTx(user, (tx) => tx`select count(*)::int n from public.alert_events where household_id = ${hid} and type = 'DEVICE_OFFLINE'
      and not is_simulation and started_at > now() - interval '7 days'`),
  ]);
  const keys = progress.map((p) => p.tour_key as string);
  return {
    members: r!.members as number, membersWithPush: r!.members_with_push as number,
    membersChecklistComplete: r!.members_checklist_complete as number, membersPractised: r!.members_practised as number,
    offlineAlerts7d: off!.n as number,
    myProgress: keys,
    pushConfigured: pushReady(),
  };
}
export type Readiness = Awaited<ReturnType<typeof householdReadiness>>;

/** Administrator view: coordination figures for the household's recent GENUINE incidents (practice and
 *  device-test incidents excluded). Counts and delays only; no individual responses are listed. */
export async function incidentCoordination(user: Member, days = 30, limit = 5) {
  // householdTx's adminOnly is enforced by the tenant router in database mode only; check here too.
  if (user.membership.role !== "admin") throw new AppError("FORBIDDEN", 403);
  return householdTx(user, async (tx) => {
    const rows = await tx`
      select a.id, a.type, a.started_at, a.status,
        (select count(*)::int from public.alert_acknowledgements k where k.alert_id = a.id) acks,
        (select min(k.acknowledged_at) from public.alert_acknowledgements k where k.alert_id = a.id) first_ack,
        (select count(*)::int from (select distinct on (r.user_id) r.status from public.incident_responses r where r.alert_id = a.id
           order by r.user_id, r.created_at desc, r.id desc) x where x.status = 'outside') outside,
        (select count(*)::int from (select distinct on (r.user_id) r.status from public.incident_responses r where r.alert_id = a.id
           order by r.user_id, r.created_at desc, r.id desc) x where x.status = 'needs_assistance') assistance,
        (select count(*)::int from public.notification_logs l where l.alert_id = a.id and l.channel = 'push' and l.status = 'sent') push_sent,
        (select count(*)::int from public.notification_logs l where l.alert_id = a.id and l.channel = 'push' and l.status = 'failed') push_failed,
        (select count(*)::int from public.notification_logs l where l.alert_id = a.id and l.channel = 'push' and l.status = 'skipped') push_skipped
      from public.alert_events a
      where a.household_id = ${user.membership.householdId} and not a.is_simulation
        and not coalesce((a.details ->> 'software_simulation')::boolean, false)
        and a.severity in ('critical', 'warning') and a.started_at > now() - make_interval(days => ${days})
      order by a.started_at desc limit ${limit}`;
    return rows.map((r) => ({
      id: r.id as string, type: r.type as string, startedAt: new Date(r.started_at).toISOString(), status: r.status as string,
      acks: r.acks as number, firstAckMinutes: r.first_ack ? Math.max(0, Math.round((new Date(r.first_ack).getTime() - new Date(r.started_at).getTime()) / 60000)) : null,
      outside: r.outside as number, assistance: r.assistance as number,
      push: { sent: r.push_sent as number, failed: r.push_failed as number, skipped: r.push_skipped as number },
    }));
  }, { adminOnly: true });
}

/** History "last 7 days" summary (P5-13): recorded counts only. No score, no percentage, no claim that
 *  zero incidents means no leak (the page says so). */
export async function activitySummary(user: Member) {
  const hid = user.membership.householdId;
  const [[r], [p]] = await Promise.all([
    householdTx(user, (tx) => tx`select
        count(*) filter (where not a.is_simulation and a.severity in ('critical', 'warning') and a.type not in ('DEVICE_OFFLINE', 'POWER_FAILURE'))::int incidents,
        count(*) filter (where a.is_simulation and a.severity in ('critical', 'warning'))::int practice_incidents,
        count(*) filter (where not a.is_simulation and a.type in ('DEVICE_OFFLINE', 'POWER_FAILURE'))::int interruptions,
        (select count(*)::int from public.alert_events x where x.household_id = ${hid} and x.status = 'active'
           and not exists (select 1 from public.alert_acknowledgements k where k.alert_id = x.id and k.user_id = ${user.id})) unseen_active
      from public.alert_events a where a.household_id = ${hid} and a.started_at > now() - interval '7 days'`),
    asUser(user.id, (tx) => tx`select count(*)::int n from public.tutorial_progress where user_id = ${user.id} and tour_key like 'practice.%' and completed_at is not null`),
  ]);
  return { incidents: r!.incidents as number, practiceIncidents: r!.practice_incidents as number, interruptions: r!.interruptions as number,
    unseenActive: r!.unseen_active as number, myPracticeCompletions: p!.n as number };
}
