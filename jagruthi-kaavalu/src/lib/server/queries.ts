import "server-only";
import { uploadIntervalMs } from "@/lib/domain/analytics";
import { asUser } from "./db";
import { databaseTenancy, householdTx } from "./tenancy/household";
import { memberNames } from "./tenancy/views";
import type { CurrentUser, Membership } from "./auth";
import { deriveHomeState, isStale, type HomeState } from "@/lib/domain/status";
import { isExperimentalOnly } from "@/lib/domain/experimental-detection";

type Member = CurrentUser & { membership: Membership };

export type IncidentLite = { id: string; type: string; severity: string; startedAt: string; isSimulation: boolean; software: boolean; deviceId: string };
export type HouseholdStatus = {
  householdName: string;
  state: HomeState;
  device: null | {
    id: string; name: string; kind: "physical" | "virtual"; serial: string; lastSeenAt: string | null; online: boolean;
    valveReported: string | null; valveMode: string | null; valveValidated: boolean;
    /** Phase 5: time of the latest reading in which BOTH gas sensors were valid (not the same as last contact). */
    lastValidGasAt: string | null;
    warmingUp: boolean; sensorsValid: boolean | null;
  };
  temperature: number | null; humidity: number | null; envAt: string | null;
  /** The possible-leak incident shown by the emergency view. A genuine (non-practice) incident always
   *  takes precedence over a practice one, on any of the household's devices. */
  activeLeak: null | { id: string; startedAt: string; isSimulation: boolean; software: boolean; experimental: boolean; ackedByMe: boolean; ackCount: number;
    myResponse: "outside" | "needs_assistance" | null; outsideCount: number; assistanceCount: number; deviceId: string };
  /** Phase 5: every unresolved incident of the household (all active devices), genuine first. */
  activeIncidents: IncidentLite[];
  latestAlert: null | { id: string; type: string; severity: string; startedAt: string; status: string; isSimulation: boolean; experimental: boolean };
  command: null | { id: string; status: string; isSimulation: boolean; requestedAt: string; deliveredAt: string | null;
    executedAt: string | null; finishedAt: string | null; expiresAt: string; failureReason: string | null };
  simulation: null | { id: string; scenario: string; status: string; mode: string };
  serverTime: string;
};

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** Everything Home and the emergency overlay need, in one RLS-scoped transaction. */
export async function householdStatus(user: Member): Promise<HouseholdStatus> {
  return householdTx(user, async (tx) => {
    const now = Date.now();
    const hid = user.membership.householdId;
    const devices = await tx`
      select d.id, d.name, d.kind, d.serial, d.last_seen_at, d.valve_hardware_validated,
             s.valve_reported, s.valve_mode, s.mq6_valid, s.mq2_valid, s.warming_up, s.sample_interval_ms, s.system_status
      from public.devices d left join public.device_status s on s.device_id = d.id
      where d.household_id = ${hid} and d.state = 'active'
      order by (d.kind = 'physical') desc`;
    const [sim] = await tx`select id, device_id, scenario, status, mode from public.simulation_sessions
      where household_id = ${hid} and status in ('running', 'paused') order by started_at desc limit 1`;
    // Unresolved incidents across ALL active devices (a practice run on the virtual device must never
    // hide a genuine incident on the physical one). Genuine first, then critical, then newest.
    const ids = devices.map((x) => x.id as string);
    const active = ids.length ? await tx`
      select a.id, a.type, a.severity, a.started_at, a.is_simulation, a.details, a.device_id
      from public.alert_events a where a.household_id = ${hid} and a.status = 'active' and a.device_id = any(${ids}::uuid[])
      order by a.is_simulation, (a.severity = 'critical') desc, a.started_at desc limit 20` : [];
    const leakRow = active.find((a) => a.type === "POSSIBLE_LEAK");
    // Shown device: the device of the leak being shown, else the practice device, else physical first.
    const d = (leakRow && devices.find((x) => x.id === leakRow.device_id))
      ?? devices.find((x) => sim && x.id === sim.device_id) ?? devices[0] ?? null;

    let env: { t: number | null; h: number | null; at: string | null } = { t: null, h: null, at: null };
    let lastValidGasAt: string | null = null;
    if (d) {
      const [r] = d.kind === "physical"
        ? await tx`select temperature_celsius t, humidity_percent h, sampled_at at from public.sensor_readings
            where device_id = ${d.id} and dht22_valid order by sampled_at desc limit 1`
        : await tx`select temperature_celsius t, humidity_percent h, sampled_at at from public.simulation_readings
            where device_id = ${d.id} and dht22_valid order by id desc limit 1`;
      if (r) env = { t: r.t === null ? null : Number(r.t), h: r.h === null ? null : Number(r.h), at: new Date(r.at).toISOString() };
      // Bounded: walks the (device_id, sampled_at desc) index from the newest reading.
      const [g] = d.kind === "physical"
        ? await tx`select sampled_at at from public.sensor_readings where device_id = ${d.id} and mq6_valid and mq2_valid order by sampled_at desc limit 1`
        : await tx`select sampled_at at from public.simulation_readings where device_id = ${d.id} and mq6_valid and mq2_valid order by id desc limit 1`;
      lastValidGasAt = iso(g?.at);
    }
    let leakExtra = { ackedByMe: false, ackCount: 0, myResponse: null as "outside" | "needs_assistance" | null, outsideCount: 0, assistanceCount: 0 };
    if (leakRow) {
      const [k] = await tx`select
          exists (select 1 from public.alert_acknowledgements k where k.alert_id = ${leakRow.id} and k.user_id = ${user.id}) as acked_by_me,
          (select count(*)::int from public.alert_acknowledgements k where k.alert_id = ${leakRow.id}) as ack_count`;
      const resp = await tx`select distinct on (user_id) user_id::text, status from public.incident_responses
          where alert_id = ${leakRow.id} order by user_id, created_at desc, id desc`;
      leakExtra = { ackedByMe: k!.acked_by_me, ackCount: k!.ack_count,
        myResponse: (resp.find((r) => r.user_id === user.id)?.status as "outside" | "needs_assistance" | undefined) ?? null,
        outsideCount: resp.filter((r) => r.status === "outside").length, assistanceCount: resp.filter((r) => r.status === "needs_assistance").length };
    }
    const [latest] = d ? await tx`select a.id, a.type, a.severity, a.started_at, a.status, a.is_simulation, a.details from public.alert_events a
      where a.household_id = ${hid} and a.device_id = any(${ids}::uuid[])
      order by (a.status = 'active') desc, a.is_simulation, (a.severity = 'critical') desc, a.started_at desc limit 1` : [];
    const [cmd] = d ? await tx`select id, status, is_simulation, requested_at, delivered_at, executed_at, finished_at, expires_at, failure_reason
      from public.device_commands where device_id = ${d.id} order by requested_at desc limit 1` : [];
    // An open request whose deadline has passed is presented as EXPIRED (the row itself is marked EXPIRED at
    // the device's next poll or the next request): it can never be shown as still pending, and a new
    // request can be made.
    if (cmd && ["REQUESTED", "AUTHORIZED", "QUEUED"].includes(cmd.status) && new Date(cmd.expires_at).getTime() <= now) cmd.status = "EXPIRED";
    if (cmd && cmd.status === "DELIVERED" && new Date(cmd.expires_at).getTime() <= now) cmd.status = "UNCONFIRMED";
    const uploadMs = uploadIntervalMs(d?.kind === "virtual" ? "virtual" : "physical", d?.sample_interval_ms);
    const lastSeen = iso(d?.last_seen_at);
    const reportedOffline = d?.system_status === "OFFLINE" || d?.system_status === "LINK_DOWN";
    const shownTypes = active.filter((a) => d && a.device_id === d.id).map((a) => a.type as string);
    const state = deriveHomeState({
      now,
      device: d ? {
        kind: d.kind, lastSeenAt: reportedOffline ? null : lastSeen, uploadIntervalMs: uploadMs, warmingUp: !!d.warming_up,
        mq6Valid: d.mq6_valid, mq2Valid: d.mq2_valid, simulationRunning: !!sim && sim.device_id === d.id, lastValidGasAt,
      } : null,
      activeAlertTypes: shownTypes,
      latestCommand: cmd ? { status: cmd.status, isSimulation: cmd.is_simulation } : null,
      valveReported: d?.valve_reported ?? null,
    });
    return {
      householdName: user.membership.householdName,
      state,
      device: d ? {
        id: d.id, name: d.name, kind: d.kind, serial: d.serial, lastSeenAt: lastSeen,
        online: !reportedOffline && !isStale(lastSeen, uploadMs, now),
        valveReported: d.valve_reported, valveMode: d.valve_mode, valveValidated: d.valve_hardware_validated,
        lastValidGasAt, warmingUp: !!d.warming_up,
        sensorsValid: d.mq6_valid === null || d.mq2_valid === null ? null : !!(d.mq6_valid && d.mq2_valid),
      } : null,
      temperature: env.t, humidity: env.h, envAt: env.at,
      activeLeak: leakRow ? {
        id: leakRow.id, startedAt: new Date(leakRow.started_at).toISOString(), isSimulation: leakRow.is_simulation,
        software: !!leakRow.details?.software_simulation, experimental: isExperimentalOnly(leakRow.details), deviceId: leakRow.device_id, ...leakExtra,
      } : null,
      activeIncidents: active.map((a) => ({ id: a.id as string, type: a.type as string, severity: a.severity as string, startedAt: new Date(a.started_at).toISOString(),
        isSimulation: a.is_simulation as boolean, software: !!a.details?.software_simulation, deviceId: a.device_id as string })),
      latestAlert: latest ? { id: latest.id, type: latest.type, severity: latest.severity, startedAt: new Date(latest.started_at).toISOString(), status: latest.status, isSimulation: latest.is_simulation, experimental: isExperimentalOnly(latest.details) } : null,
      command: cmd ? { id: cmd.id, status: cmd.status, isSimulation: cmd.is_simulation, requestedAt: new Date(cmd.requested_at).toISOString(),
        deliveredAt: iso(cmd.delivered_at), executedAt: iso(cmd.executed_at), finishedAt: iso(cmd.finished_at), expiresAt: new Date(cmd.expires_at).toISOString(),
        failureReason: (cmd.failure_reason as string | null) ?? null } : null,
      simulation: sim ? { id: sim.id, scenario: sim.scenario, status: sim.status, mode: sim.mode } : null,
      serverTime: new Date(now).toISOString(),
    };
  });
}

/** Alerts page (Phase 5 notification centre): bounded, newest first; `limit` grows with "Show more".
 *  Active incidents are always included in full (they are few: one per device and type). */
export async function alertsList(user: Member, limit = 40) {
  const n = Math.min(Math.max(Math.trunc(limit) || 40, 10), 200);
  return householdTx(user, async (tx) => {
    const rows = await tx`
      select a.id, a.type, a.severity, a.status, a.is_simulation, a.started_at, a.resolved_at, a.details, d.name as device_name,
        exists (select 1 from public.alert_acknowledgements k where k.alert_id = a.id and k.user_id = ${user.id}) as acked_by_me,
        (select count(*)::int from public.alert_acknowledgements k where k.alert_id = a.id) as ack_count,
        (select c.status from public.device_commands c where c.device_id = a.device_id and c.requested_at >= a.started_at
           order by c.requested_at desc limit 1) as command_status,
        a.device_id
      from public.alert_events a join public.devices d on d.id = a.device_id
      where a.household_id = ${user.membership.householdId}
      order by (a.status = 'active') desc, a.started_at desc limit ${n + 1}`;
    const map = (r: (typeof rows)[number]) => ({
      id: r.id as string, type: r.type as string, severity: r.severity as string, status: r.status as string, isSimulation: r.is_simulation as boolean,
      software: !!r.details?.software_simulation, experimental: isExperimentalOnly(r.details), startedAt: new Date(r.started_at).toISOString(),
      resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null, deviceName: r.device_name as string, deviceId: r.device_id as string,
      ackedByMe: r.acked_by_me as boolean, ackCount: r.ack_count as number, commandStatus: (r.command_status as string | null) ?? null,
    });
    const hasMore = rows.length > n;
    const page = rows.slice(0, n);
    return { active: page.filter((r) => r.status === "active").map(map), previous: page.filter((r) => r.status !== "active").map(map), hasMore, limit: n };
  });
}

export type TimelineCategory = "all" | "leak" | "device" | "sensor";
export type TimelineSource = "all" | "real" | "practice";
/** History (Phase 5: category and source filters applied in SQL; `ref` links to the incident). */
export async function timeline(user: Member, days: number, filter: { category?: TimelineCategory; source?: TimelineSource } = {}) {
  const cat = filter.category ?? "all", src = filter.source ?? "all";
  return householdTx(user, async (tx) => {
    const rows = await tx`select at, kind, code, is_simulation, ref from public.household_timeline
      where household_id = ${user.membership.householdId} and at > now() - make_interval(days => ${days})
      ${src === "real" ? tx`and not is_simulation` : src === "practice" ? tx`and is_simulation` : tx``}
      ${cat === "leak" ? tx`and ((kind in ('alert', 'alert_resolved', 'acknowledgement') and code = 'POSSIBLE_LEAK') or kind in ('command', 'response'))`
        : cat === "device" ? tx`and kind in ('alert', 'alert_resolved', 'acknowledgement') and code in ('DEVICE_OFFLINE', 'POWER_FAILURE')`
        : cat === "sensor" ? tx`and kind in ('alert', 'alert_resolved', 'acknowledgement') and code in ('SENSOR_FAULT', 'DHT_FAILURE')` : tx``}
      order by at desc limit 200`;
    // provisional experimental incidents keep their own label in History
    const refs = rows.filter((r) => r.kind !== "command" && r.ref).map((r) => r.ref as string);
    const expIds = new Set(refs.length ? (await tx`select id::text, details from public.alert_events where id::text = any(${refs}::text[])`)
      .filter((a) => isExperimentalOnly(a.details)).map((a) => a.id as string) : []);
    return rows.map((r) => ({ at: new Date(r.at).toISOString(), kind: r.kind as string, code: r.code as string, isSimulation: r.is_simulation as boolean,
      experimental: r.kind !== "command" && expIds.has(r.ref as string),
      // alerts, acknowledgements and responses reference an incident; commands reference themselves
      alertId: r.kind === "command" ? null : (r.ref as string) }));
  });
}

export async function familyData(user: Member) {
  return asUser(user.id, async (tx) => {
    const hid = user.membership.householdId;
    const members = await tx`select m.user_id, m.role, m.joined_at, m.occupies_seat, p.display_name, p.email::text
      from public.household_members m join public.profiles p on p.id = m.user_id
      where m.household_id = ${hid} order by (m.role = 'admin') desc, m.joined_at`;
    const isAdmin = user.membership.role === "admin";
    // pending invitations, plus recently expired ones that can be re-issued (admins only; RLS also enforces it)
    const invitations = isAdmin ? await tx`select id, email::text, expires_at, created_at,
        case when status = 'pending' and expires_at <= now() then 'expired' else status::text end as status
      from public.household_invitations
      where household_id = ${hid} and (status = 'pending' or (status = 'expired' and expires_at > now() - interval '14 days'))
      order by created_at` : [];
    const [usage] = await tx`select * from public.household_seat_usage(${hid})`;
    const [transfer] = await tx`select t.id, t.to_user, t.expires_at, coalesce(nullif(p.display_name, ''), p.email::text) as to_name
      from public.household_admin_transfers t join public.profiles p on p.id = t.to_user
      where t.household_id = ${hid} and t.status = 'pending' and t.expires_at > now()`;
    const [h] = await tx`select name, created_at from public.households where id = ${hid}`;
    return {
      household: { name: h!.name as string, createdAt: new Date(h!.created_at).toISOString() },
      members: members.map((m) => ({ id: m.user_id as string, role: m.role as "admin" | "member", name: (m.display_name as string) || (m.email as string),
        email: m.email as string, joinedAt: new Date(m.joined_at).toISOString(), occupiesSeat: m.occupies_seat as boolean })),
      invitations: invitations.map((i) => ({ id: i.id as string, email: i.email as string, expiresAt: new Date(i.expires_at).toISOString(),
        createdAt: new Date(i.created_at).toISOString(), status: i.status as "pending" | "expired" })),
      seats: { total: 3, used: usage!.seats_used as number, pending: usage!.pending_invitations as number, adminHasSeat: usage!.admin_has_seat as boolean },
      transfer: transfer ? { id: transfer.id as string, toUser: transfer.to_user as string, toName: transfer.to_name as string, expiresAt: new Date(transfer.expires_at).toISOString() } : null,
    };
  });
}
export type FamilyData = Awaited<ReturnType<typeof familyData>>;

/** A pending proposal to make the signed-in member the household administrator. */
export async function incomingTransfer(user: Member) {
  return asUser(user.id, async (tx) => {
    const [t] = await tx`select t.id, t.expires_at, coalesce(nullif(p.display_name, ''), p.email::text) as from_name
      from public.household_admin_transfers t join public.profiles p on p.id = t.from_user
      where t.to_user = ${user.id} and t.household_id = ${user.membership.householdId} and t.status = 'pending' and t.expires_at > now()`;
    return t ? { id: t.id as string, fromName: t.from_name as string, expiresAt: new Date(t.expires_at).toISOString() } : null;
  });
}

/** Household security and management activity for the administrator (RLS: own household,
 *  administrators only). Account-level events (password changes, sign-outs) are not
 *  household-scoped and are not shown here. */
export async function householdActivity(user: Member, limit = 100) {
  if (databaseTenancy()) {
    // Phase 4.5: device/alert/command audit lives in the household database, membership audit in the control plane
    const hid = user.membership.householdId;
    const q = (tx: Parameters<Parameters<typeof asUser>[1]>[0]) => tx`select a.action, a.outcome, a.created_at, a.actor_type, a.actor_id::text
      from public.audit_logs a where a.household_id = ${hid} and a.action not like 'auth.%' order by a.created_at desc limit ${limit}`;
    const [cp, tn] = await Promise.all([asUser(user.id, q), householdTx(user, q, { adminOnly: true })]);
    const rows = [...cp, ...tn].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).slice(0, limit);
    const names = await memberNames(user, [...new Set(rows.map((r) => r.actor_id as string | null).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x)))]);
    return rows.map((r) => ({ action: r.action as string, outcome: r.outcome as "ok" | "rejected", at: new Date(r.created_at).toISOString(),
      actor: r.actor_type === "device" ? null : (names.get(r.actor_id as string) ?? ""), device: r.actor_type === "device" }));
  }
  return asUser(user.id, async (tx) => {
    const rows = await tx`select a.action, a.outcome, a.created_at, a.actor_type, coalesce(nullif(p.display_name, ''), '') as actor_name
      from public.audit_logs a left join public.profiles p on p.id = a.actor_id
      where a.household_id = ${user.membership.householdId} and a.action not like 'auth.%'
      order by a.created_at desc limit ${limit}`;
    return rows.map((r) => ({ action: r.action as string, outcome: r.outcome as "ok" | "rejected", at: new Date(r.created_at).toISOString(),
      actor: r.actor_type === "device" ? null : (r.actor_name as string), device: r.actor_type === "device" }));
  });
}

export async function deviceList(user: Member) {
  return householdTx(user, async (tx) => {
    const rows = await tx`select d.id, d.serial, d.name, d.kind, d.firmware_version, d.paired_at, d.last_seen_at, d.valve_hardware_validated,
        s.mq6_valid, s.mq2_valid, s.dht22_valid, s.sample_interval_ms, s.system_status
      from public.devices d left join public.device_status s on s.device_id = d.id
      where d.household_id = ${user.membership.householdId} and d.state = 'active' order by (d.kind = 'physical') desc`;
    return rows.map((r) => {
      const last = r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null;
      const upload = uploadIntervalMs(r.kind, r.sample_interval_ms);
      return {
        id: r.id as string, serial: r.serial as string, name: r.name as string, kind: r.kind as "physical" | "virtual",
        firmware: r.firmware_version as string | null, pairedAt: r.paired_at ? new Date(r.paired_at).toISOString() : null, lastSeenAt: last,
        online: r.system_status !== "OFFLINE" && !isStale(last, upload, Date.now()),
        health: r.mq6_valid === null || r.mq2_valid === null ? "unknown" : r.mq6_valid && r.mq2_valid ? "good" : "fault",
        valveValidated: r.valve_hardware_validated as boolean,
      };
    });
  });
}

// Household analytics moved to src/lib/server/analytics/ (Phase 3). The previous version computed
// availability as "distinct minutes with a reading / minutes in the window" and mixed practice
// with real alerts in warning and acknowledgement figures; both are corrected there.

export async function tutorialState(userId: string) {
  return asUser(userId, async (tx) => {
    const rows = await tx`select tour_key from public.tutorial_progress where user_id = ${userId} and completed_at is not null`;
    return rows.map((r) => r.tour_key as string);
  });
}

export async function preferences(userId: string) {
  return asUser(userId, async (tx) => {
    const [p] = await tx`select notify_push, notify_email, large_text, reduced_motion, notify_info, notify_connectivity from public.user_preferences where user_id = ${userId}`;
    return { notifyPush: p?.notify_push ?? true, largeText: p?.large_text ?? false, reducedMotion: p?.reduced_motion ?? false,
      notifyInfo: p?.notify_info ?? true, notifyConnectivity: p?.notify_connectivity ?? true };
  });
}
