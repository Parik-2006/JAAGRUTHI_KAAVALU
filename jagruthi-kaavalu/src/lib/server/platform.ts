import "server-only";
import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { asService, asUser, connectionIdentity } from "./db";
import type { CurrentUser } from "./auth";
import { AppError } from "./errors";
import { pushReady } from "./services/notifications";
import { databaseTenancy } from "./tenancy/household";
import { tenantServiceTx } from "./tenancy/router";
import { tenantPools } from "./tenancy/pools";
import type { AnalyticsRange } from "@/lib/domain/analytics";
import { fleetCoverage, platformInsights, type FleetDevice, type FleetHour, type PlatformSnapshot } from "@/lib/domain/platform";

/* Platform (system administrator) service. Rules for every function here:
 *  - the caller must be a system administrator (checked here AND inside each database function);
 *  - runs as role `authenticated` (asUser): household rows stay behind RLS, platform data comes from
 *    the aggregate-only SECURITY DEFINER functions of migration 0012;
 *  - returns counts, statuses and one-way household references (H-xxxxxxxx), never names, emails,
 *    member identities, secrets or sensor values of individual households;
 *  - every query is bounded (period <= 31 days, LIMIT, or a fixed-size aggregate).
 * Definitions: docs/architecture/SYSTEM_ADMIN_ARCHITECTURE.md. */

export function assertSystemAdmin(u: CurrentUser) { if (u.systemRole !== "system_admin") throw new AppError("FORBIDDEN", 403); }
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** Raw retention period used by the maintenance command (documented default). */
export const RAW_RETENTION_DAYS = Number(process.env.RAW_RETENTION_DAYS ?? 30);

// ---------------------------------------------------------------- overview and rollup status
export async function platformOverview(u: CurrentUser) {
  assertSystemAdmin(u);
  const [o] = await asUser(u.id, (tx) => tx`select * from public.platform_overview()`);
  return Object.fromEntries(Object.entries(o!).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), Number(v)])) as Record<string, number>;
}

export async function rollupStatus(u: CurrentUser) {
  assertSystemAdmin(u);
  if (databaseTenancy()) return tenantRollupStatus(u);
  return asUser(u.id, async (tx) => {
    const [q] = await tx`select count(*)::int total, count(*) filter (where hour_start + interval '1 hour' <= now())::int ready,
        min(hour_start) filter (where hour_start + interval '1 hour' <= now()) oldest_ready, count(*) filter (where reason = 'late')::int late,
        count(*) filter (where reason = 'backfill')::int backfill, min(hour_start) oldest
      from public.sensor_hourly_dirty`;
    const [st] = await tx`select backfill_boundary, backfill_enqueued_from::text enqueued_from, raw_purged_before, aggregation_version from public.rollup_state where id = 1`;
    const runs = await tx`select distinct on (task) task, status, started_at, finished_at, items, error from public.maintenance_runs order by task, started_at desc`;
    const [ok] = await tx`select max(finished_at) at from public.maintenance_runs where task = 'rollup' and status = 'ok'`;
    const recent = await tx`select id, task, status, started_at, finished_at, items from public.maintenance_runs order by started_at desc limit 10`;
    const now = Date.now();
    return {
      dirtyTotal: q!.total as number, readyDirty: q!.ready as number, lateMarks: q!.late as number, backfillMarks: q!.backfill as number,
      oldestReadyAt: iso(q!.oldest_ready), oldestDirtyAt: iso(q!.oldest),
      oldestReadyHours: q!.oldest_ready ? (now - new Date(q!.oldest_ready).getTime()) / 3_600_000 : null,
      backfillBoundary: iso(st?.backfill_boundary), backfillComplete: st?.enqueued_from === "-infinity",
      backfillEnqueuedFrom: st?.enqueued_from === "-infinity" ? null : iso(st?.enqueued_from), rawPurgedBefore: iso(st?.raw_purged_before),
      aggregationVersion: st?.aggregation_version ?? null,
      lastSuccessAt: iso(ok?.at), lastSuccessAgeHours: ok?.at ? (now - new Date(ok.at).getTime()) / 3_600_000 : null,
      lastRuns: runs.map((r) => ({ task: r.task as string, status: r.status as string, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), items: r.items as number, failed: !!r.error })),
      recentRuns: recent.map((r) => ({ id: Number(r.id), task: r.task as string, status: r.status as string, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), items: r.items as number })),
    };
  });
}

// ---------------------------------------------------------------- households
export const HOUSEHOLD_STATUS = ["all", "active", "archived", "demonstration"] as const;
export const HOUSEHOLD_DEVICE = ["all", "with_device", "no_device", "disconnected", "never_reported", "issues"] as const;
export const HOUSEHOLD_SORT = ["created_desc", "created_asc", "contact_desc", "members_desc"] as const;
export const PAGE_SIZE = 25;

export async function platformHouseholds(u: CurrentUser, q: { search?: string; status?: string; device?: string; sort?: string; page?: number }) {
  assertSystemAdmin(u);
  const status = (HOUSEHOLD_STATUS as readonly string[]).includes(q.status ?? "") ? q.status! : "all";
  const device = (HOUSEHOLD_DEVICE as readonly string[]).includes(q.device ?? "") ? q.device! : "all";
  const sort = (HOUSEHOLD_SORT as readonly string[]).includes(q.sort ?? "") ? q.sort! : "created_desc";
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), 4000);
  const search = (q.search ?? "").slice(0, 12);
  const rows = await asUser(u.id, (tx) => tx`select * from public.platform_households(${search}, ${status}, ${device}, ${sort}, ${PAGE_SIZE}, ${(page - 1) * PAGE_SIZE})`);
  return {
    filters: { search, status, device, sort, page },
    total: rows.length ? Number(rows[0]!.total) : 0,
    items: rows.map((r) => ({
      ref: r.household_ref as string, createdOn: String(r.created_on instanceof Date ? r.created_on.toISOString().slice(0, 10) : r.created_on).slice(0, 10),
      status: r.status as "active" | "archived", demo: r.is_demonstration as boolean, members: r.members as number, adminAssigned: r.admin_assigned as boolean,
      adminUsesSeat: r.admin_uses_seat as boolean, seatsUsed: r.seats_used as number, pendingInvitations: r.pending_invitations as number,
      device: r.physical_device as "none" | "connected" | "disconnected" | "never_reported", practice: r.has_practice_device as boolean,
      lastContact: iso(r.last_device_contact), researchConsent: r.research_consent as boolean, issues: r.issues as string[],
    })),
  };
}

export async function platformHouseholdDetail(u: CurrentUser, ref: string) {
  assertSystemAdmin(u);
  if (!/^H-[0-9a-f]{8}$/.test(ref)) throw new AppError("NOT_FOUND", 404);
  const [r] = await asUser(u.id, (tx) => tx`select public.platform_household_detail(${ref}) d`);
  if (!r?.d) throw new AppError("NOT_FOUND", 404);
  return r.d as {
    ref: string; createdOn: string; archivedOn: string | null; isDemonstration: boolean; researchConsent: boolean; members: number; adminAssigned: boolean;
    seatsUsed: number; pendingInvitations: number; incidents30d: { real: number; testMode: number; practice: number; activeNow: number };
    devices: { id: string; serial: string; kind: string; state: string; firmware: string | null; pairedOn: string | null; lastContact: string | null; connected: boolean | null;
      sensorsValid: { mq6: boolean | null; mq2: boolean | null; dht: boolean | null } }[];
  };
}

// ---------------------------------------------------------------- devices
export const DEVICE_FILTERS = ["all", "connected", "disconnected", "never_reported", "unpaired", "physical", "virtual", "issues", "revoked"] as const;
export type DeviceFilter = (typeof DEVICE_FILTERS)[number];

/** Device fleet list. System administrators read devices and device_status through their RLS
 *  policies (device-level engineering data); household identity is shown only as a reference. */
export async function platformDevices(u: CurrentUser, q: { search?: string; filter?: string; firmware?: string; page?: number }) {
  assertSystemAdmin(u);
  const filter: DeviceFilter = (DEVICE_FILTERS as readonly string[]).includes(q.filter ?? "") ? (q.filter as DeviceFilter) : "all";
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), 4000);
  const search = (q.search ?? "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
  const firmware = (q.firmware ?? "").slice(0, 40);
  return asUser(u.id, async (tx) => {
    const fresh = tx`d.last_seen_at > now() - make_interval(secs => public.evidence_window_s(s.sample_interval_ms))`;
    const cond = filter === "connected" ? tx`and d.kind = 'physical' and d.state = 'active' and ${fresh}`
      : filter === "disconnected" ? tx`and d.kind = 'physical' and d.state = 'active' and d.household_id is not null and d.last_seen_at is not null and not coalesce(${fresh}, false)`
      : filter === "never_reported" ? tx`and d.kind = 'physical' and d.last_seen_at is null and d.state <> 'revoked'`
      : filter === "unpaired" ? tx`and d.state = 'unpaired'`
      : filter === "physical" ? tx`and d.kind = 'physical' and d.state <> 'revoked'`
      : filter === "virtual" ? tx`and d.kind = 'virtual' and d.state <> 'revoked'`
      : filter === "revoked" ? tx`and d.state = 'revoked'`
      : filter === "issues" ? tx`and d.kind = 'physical' and d.state = 'active' and (d.last_seen_at is null or not coalesce(${fresh}, false) or s.mq6_valid = false or s.mq2_valid = false or d.firmware_version is null)`
      : tx`and d.state <> 'revoked'`;
    const fw = firmware === "" ? tx`` : firmware === "unknown" ? tx`and d.firmware_version is null` : tx`and d.firmware_version = ${firmware}`;
    // a household reference (H-xxxxxxxx) matches by prefix; anything else matches the serial
    const srch = !search ? tx`` : /^H-[0-9A-F]{1,8}$/.test(search)
      ? tx`and public.household_ref(d.household_id) like ${"H-" + search.slice(2).toLowerCase() + "%"}`
      : tx`and upper(d.serial) like ${"%" + search + "%"}`;
    const rows = await tx`select d.id, d.serial, d.name, d.kind, d.state, public.household_ref(d.household_id) href, d.firmware_version, d.created_at, d.paired_at,
        d.last_seen_at, s.sample_interval_ms, public.evidence_window_s(s.sample_interval_ms) gw, s.updated_at status_at, s.mq6_valid, s.mq2_valid, s.dht22_valid,
        s.warming_up, count(*) over () total
      from public.devices d left join public.device_status s on s.device_id = d.id
      where true ${cond} ${fw} ${srch}
      order by d.kind, d.last_seen_at desc nulls last, d.created_at desc
      limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`;
    const now = Date.now();
    return {
      filters: { search, filter, firmware, page },
      total: rows.length ? Number(rows[0]!.total) : 0,
      items: rows.map((r) => {
        const seen = r.last_seen_at ? new Date(r.last_seen_at).getTime() : null;
        const connected = r.kind === "physical" ? (seen !== null && now - seen <= Number(r.gw) * 1000) : null;
        return {
          id: r.id as string, serial: r.serial as string, name: r.name as string, kind: r.kind as "physical" | "virtual", state: r.state as string,
          householdRef: r.href as string | null, firmware: r.firmware_version as string | null, registeredAt: iso(r.created_at)!, pairedAt: iso(r.paired_at),
          lastContact: iso(r.last_seen_at), statusAt: iso(r.status_at), connectivity: r.kind === "virtual" ? "virtual" : r.state === "revoked" ? "revoked"
            : seen === null ? "never_reported" : connected ? "connected" : "disconnected",
          sensors: { mq6: r.mq6_valid as boolean | null, mq2: r.mq2_valid as boolean | null, dht: r.dht22_valid as boolean | null },
          warmingUp: !!r.warming_up, sampleIntervalMs: r.sample_interval_ms as number | null,
        };
      }),
    };
  });
}

export async function platformDeviceDetail(u: CurrentUser, id: string) {
  assertSystemAdmin(u);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new AppError("NOT_FOUND", 404);
  return asUser(u.id, async (tx) => {
    const [d] = await tx`select d.id, d.serial, d.name, d.kind, d.state, public.household_ref(d.household_id) href, d.household_id is not null paired,
        d.firmware_version, d.created_at, d.paired_at, d.last_seen_at, d.valve_hardware_validated,
        s.sample_interval_ms, public.evidence_window_s(s.sample_interval_ms) gw, s.updated_at, s.uptime_s, s.rssi_dbm, s.mq6_valid, s.mq2_valid, s.dht22_valid,
        s.warming_up, s.comm_errors, s.valve_reported, s.valve_mode, s.system_status, s.local_warning
      from public.devices d left join public.device_status s on s.device_id = d.id where d.id = ${id}`;
    if (!d) throw new AppError("NOT_FOUND", 404);
    const [cred] = await tx`select * from public.platform_device_credential_state(${id})`;
    // last 24 h data quality: device-level counts only, through an aggregate function (system
    // administrators cannot read raw readings of non-consenting households)
    const [q] = d.kind === "physical" ? await tx`select readings n, invalid_gas, invalid_env, sequence_gaps seq_gaps, clock_flags from public.platform_device_quality(${id})` : [null];
    const seen = d.last_seen_at ? new Date(d.last_seen_at).getTime() : null;
    return {
      id: d.id as string, serial: d.serial as string, name: d.name as string, kind: d.kind as "physical" | "virtual", state: d.state as string,
      householdRef: d.href as string | null, paired: d.paired as boolean, firmware: d.firmware_version as string | null,
      registeredAt: iso(d.created_at)!, pairedAt: iso(d.paired_at), lastContact: iso(d.last_seen_at), statusAt: iso(d.updated_at),
      evidenceWindowS: Number(d.gw), sampleIntervalMs: d.sample_interval_ms as number | null,
      connected: d.kind === "physical" ? seen !== null && Date.now() - seen <= Number(d.gw) * 1000 : null,
      reported: { uptimeS: d.uptime_s === null ? null : Number(d.uptime_s), rssiDbm: d.rssi_dbm as number | null, mq6: d.mq6_valid as boolean | null, mq2: d.mq2_valid as boolean | null,
        dht: d.dht22_valid as boolean | null, warmingUp: !!d.warming_up, commErrors: d.comm_errors as number | null, valveReported: d.valve_reported as string | null,
        valveMode: d.valve_mode as string | null, systemStatus: d.system_status as string | null, localWarning: !!d.local_warning },
      valveValidated: d.valve_hardware_validated as boolean,
      credential: { live: !!cred?.has_live_credential, issuedAt: iso(cred?.credential_issued_at), revokedCount: n(cred?.credentials_revoked),
        pairingPending: !!cred?.pairing_code_pending, pairingExpiresAt: iso(cred?.pairing_code_expires_at) },
      quality24h: q ? { readings: q.n as number, invalidGas: q.invalid_gas as number, invalidEnv: q.invalid_env as number, sequenceGaps: q.seq_gaps as number, clockFlags: q.clock_flags as number } : null,
    };
  });
}

// ---------------------------------------------------------------- connectivity
export async function fleetConnectivity(u: CurrentUser, range: AnalyticsRange, now = Date.now()) {
  assertSystemAdmin(u);
  return asUser(u.id, async (tx) => {
    const devs = await tx`select * from public.platform_paired_devices()`;
    const hours = await tx`select * from public.platform_device_hours(${range.from}, ${range.to})`;
    const pend = await tx`select device_id, date_part('epoch', hour_start) * 1000 h from public.sensor_hourly_dirty where hour_start >= ${new Date(range.from.getTime() - 3_600_000)} and hour_start < ${range.to}`;
    const [st] = await tx`select date_part('epoch', backfill_enqueued_from) * 1000 ef from public.rollup_state where id = 1`;
    const devices: FleetDevice[] = devs.map((d) => ({ id: d.device_id, householdRef: d.household_ref, demo: d.is_demonstration, pairedAt: d.paired_at ? new Date(d.paired_at).getTime() : null, windowS: d.evidence_window_s }));
    const byDev = new Map<string, FleetHour[]>();
    for (const h of hours) {
      const arr = byDev.get(h.device_id) ?? []; byDev.set(h.device_id, arr);
      arr.push({ hourStart: new Date(h.hour_start).getTime(), n: h.readings, firstT: Number(h.first_t), lastT: Number(h.last_t), lastOk: h.last_ok,
        connS: Number(h.connected_s), monS: Number(h.monitored_s), gaps: h.gaps ?? [], windowS: h.evidence_window_s });
    }
    const pending = new Map<string, Set<number>>();
    for (const p of pend) { const s = pending.get(p.device_id) ?? new Set<number>(); s.add(Number(p.h)); pending.set(p.device_id, s); }
    const r = fleetCoverage({ devices, hours: byDev, pending, from: range.from.getTime(), to: range.to.getTime(), now, enqueuedFrom: st ? Number(st.ef) : Infinity });
    return { ...r, devices: r.devices.map((d) => ({ ...d, id: d.id })), backfillComplete: st ? Number(st.ef) === -Infinity : false };
  });
}

// ---------------------------------------------------------------- incidents
export async function incidentAnalytics(u: CurrentUser, range: AnalyticsRange) {
  assertSystemAdmin(u);
  return asUser(u.id, async (tx) => {
    const rows = await tx`select * from public.platform_incident_counts(${range.from}, ${range.to})`;
    const [ack] = await tx`select * from public.platform_ack_summary(${range.from}, ${range.to})`;
    const byProv = { real: 0, test_mode: 0, practice: 0, demonstration: 0 };
    const bySeverity = { critical: 0, warning: 0, info: 0 };
    const byType: Record<string, number> = {};
    const days = new Map<string, { critical: number; warning: number; info: number }>();
    let active = 0;
    for (const r of rows) {
      const k = r.demonstration ? "demonstration" : (r.provenance as "real" | "test_mode" | "practice");
      byProv[k] += r.incidents;
      if (k !== "real") continue;                         // severity/type/day figures: real incidents only
      active += r.active;
      bySeverity[r.severity as "critical" | "warning" | "info"] += r.incidents;
      byType[r.type] = (byType[r.type] ?? 0) + r.incidents;
      const day = r.day_ist instanceof Date ? r.day_ist.toISOString().slice(0, 10) : String(r.day_ist).slice(0, 10);
      const e = days.get(day) ?? { critical: 0, warning: 0, info: 0 };
      e[r.severity as "critical" | "warning" | "info"] += r.incidents; days.set(day, e);
    }
    // every IST day of the period, including days without incidents
    const daily: { day: string; critical: number; warning: number; info: number }[] = [];
    for (let t = range.from.getTime(); t < range.to.getTime(); t += 86_400_000) {
      const day = new Date(t + 19_800_000).toISOString().slice(0, 10);
      if (!daily.some((x) => x.day === day)) daily.push({ day, ...(days.get(day) ?? { critical: 0, warning: 0, info: 0 }) });
    }
    return {
      byProvenance: byProv, bySeverity, byType, activeReal: active, daily,
      ack: { incidents: ack!.incidents as number, acknowledged: ack!.acknowledged as number, households: ack!.households as number, suppressed: ack!.suppressed as boolean,
        medianS: ack!.median_s === null ? null : Number(ack!.median_s), p90S: ack!.p90_s === null ? null : Number(ack!.p90_s) },
    };
  });
}

// ---------------------------------------------------------------- notifications
export async function notificationHealth(u: CurrentUser, range: AnalyticsRange) {
  assertSystemAdmin(u);
  const [r] = await asUser(u.id, (tx) => tx`select public.platform_notification_stats(${range.from}, ${range.to}) s`);
  const s = r!.s as { outcomes: { channel: string; status: string; reason: string | null; provenance: string | null; demonstration: boolean; n: number }[];
    daily: { day_ist: string; accepted: number; failed: number; skipped: number }[];
    subscriptions: { active: number; activeWithRecentFailures: number; accountsWithActive: number; revokedAfterFailures: number; revokedOther: number; lastProviderAcceptance: string | null } };
  const push = s.outcomes.filter((o) => o.channel === "push");
  const count = (st: string) => push.filter((o) => o.status === st).reduce((a, o) => a + o.n, 0);
  const reasons = new Map<string, number>();
  for (const o of push.filter((x) => x.reason)) reasons.set(o.reason!, (reasons.get(o.reason!) ?? 0) + o.n);
  const accepted = count("sent"), failed = count("failed");
  return {
    configured: pushReady(),
    push: { accepted, failed, skipped: count("skipped"), attempts: accepted + failed, acceptedPct: accepted + failed ? Math.round((accepted / (accepted + failed)) * 1000) / 10 : null },
    inApp: s.outcomes.filter((o) => o.channel === "in_app").reduce((a, o) => a + o.n, 0),
    reasons: [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n),
    daily: s.daily.map((d) => ({ day: String(d.day_ist).slice(0, 10), accepted: d.accepted, failed: d.failed, skipped: d.skipped })),
    subscriptions: s.subscriptions,
  };
}

// ---------------------------------------------------------------- firmware
export async function firmwareInventory(u: CurrentUser) {
  assertSystemAdmin(u);
  const rows = await asUser(u.id, (tx) => tx`select coalesce(d.firmware_version, '') fw, d.kind, count(*)::int n,
      count(*) filter (where d.last_seen_at > now() - make_interval(secs => public.evidence_window_s(s.sample_interval_ms)))::int connected,
      max(d.last_seen_at) last_seen
    from public.devices d left join public.device_status s on s.device_id = d.id where d.state <> 'revoked' group by 1, 2 order by n desc, 1`);
  return rows.map((r) => ({ firmware: (r.fw as string) || null, kind: r.kind as string, devices: r.n as number, connected: r.connected as number, lastSeen: iso(r.last_seen) }));
}

// ---------------------------------------------------------------- research
export async function researchSummary(u: CurrentUser, range: AnalyticsRange) {
  assertSystemAdmin(u);
  const [r] = await asUser(u.id, (tx) => tx`select public.platform_research_summary(${range.from}, ${range.to}) s`);
  const s = r!.s as {
    households: { consenting: number; notConsenting: number; archived: number; demonstration: number };
    eligible: { devices: number; hours: number; readings: number; validGas: number; deviceTest: number; validEnv: number; mq6Valid: number; mq2Valid: number; humidityValid: number; first: string | null; last: string | null };
    notEligible: { readings: number; demonstrationReadings: number }; pendingHours: number; lab: { readings: number; sessions: number }; practiceReadings: number;
    exports: { id: number; created_at: string; dataset: string | null; purpose: string | null; row_count: number; range_from: string | null; range_to: string | null; anonymized: boolean }[];
  };
  const e = s.eligible;
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  return { ...s, quality: { validGasPct: pct(Number(e.validGas), Number(e.readings)), validEnvPct: pct(Number(e.validEnv), Number(e.readings)), deviceTestPct: pct(Number(e.deviceTest), Number(e.readings)) } };
}

/** Pseudonymised hourly research dataset (consent checked in the database at query time). */
export async function researchDataset(u: CurrentUser, range: AnalyticsRange, purpose: string) {
  assertSystemAdmin(u);
  if (databaseTenancy()) return researchDatasetFromHouseholds(u, range, purpose);
  return asUser(u.id, (tx) => tx`select * from public.platform_research_dataset(${range.from}, ${range.to}, ${purpose})`);
}

/** Phase 4.5 (database mode): the same dataset, extracted household by household. Consent is checked in
 *  the control plane immediately BEFORE extraction (which households) and AFTER it (rows of a household
 *  that withdrew consent meanwhile are dropped); device ids are replaced by per-export salted hashes in
 *  the server before anything leaves it; the export is recorded and audited like the shared-mode one. */
async function researchDatasetFromHouseholds(u: CurrentUser, range: AnalyticsRange, purpose: string) {
  if (!purpose || purpose.trim().length < 10 || purpose.trim().length > 300) throw new AppError("VALIDATION_FAILED", 422);
  const ids = (await asUser(u.id, (tx) => tx`select x from public.platform_research_consenting() x`)).map((r) => r.x as string);
  const salt = randomBytes(16).toString("hex");
  type Row = { hid: string; device_id: string; hour_start: Date; device_test: number } & Record<string, unknown>;
  const rows: Row[] = [];
  let unavailable = 0;
  for (const hid of ids) {
    try {
      const r = await tenantServiceTx(hid, (tx) => tx`select * from jk_tenant.research_hours(${range.from}, ${range.to}, 50000)`);
      for (const x of r) rows.push({ ...(x as unknown as Row), hid });
    } catch { unavailable++; }   // that household is skipped (reported), never substituted
  }
  const still = new Set((await asUser(u.id, (tx) => tx`select x from public.platform_research_still_consenting(${ids}::uuid[]) x`)).map((r) => r.x as string));
  const consented = rows.filter((r) => still.has(r.hid));
  const withdrawn = new Set(rows.filter((r) => !still.has(r.hid)).map((r) => r.hid)).size;
  const excluded = consented.filter((r) => r.device_test > 0).length;
  const key = (d: string) => createHash("sha256").update(salt + d, "utf8").digest("hex").slice(0, 12);
  const out = consented.filter((r) => r.device_test === 0).map((r) => ({
    device_key: key(r.device_id), hour_start: r.hour_start, readings: r.readings, valid_gas: r.valid_gas,
    mq6_min: r.mq6_min, mq6_max: r.mq6_max, mq6_avg: r.mq6_avg, mq2_min: r.mq2_min, mq2_max: r.mq2_max, mq2_avg: r.mq2_avg,
    t_min: r.t_min, t_max: r.t_max, t_avg: r.t_avg, h_min: r.h_min, h_max: r.h_max, h_avg: r.h_avg, connected_s: r.connected_s, monitored_s: r.monitored_s,
  })).sort((a, b) => a.device_key.localeCompare(b.device_key) || new Date(a.hour_start).getTime() - new Date(b.hour_start).getTime()).slice(0, 50_000);
  await asUser(u.id, (tx) => tx`select public.platform_record_research_export(${range.from}, ${range.to}, ${purpose}, ${out.length}, ${excluded},
    ${still.size}, ${withdrawn}, ${unavailable})`);
  if (unavailable) console.warn(`[research] ${unavailable} household database(s) unavailable during extraction`);
  return out;
}

async function tenantRollupStatus(u: CurrentUser) {
  const [r] = await asUser(u.id, (tx) => tx`select public.platform_tenant_rollup_status() s`);
  const s = r!.s as Record<string, unknown>;
  const now = Date.now();
  const last = s.lastSuccessAt ? iso(s.lastSuccessAt) : null;
  const oldest = s.oldestDirtyAt ? iso(s.oldestDirtyAt) : null;
  return {
    // database mode: progress of every household database, from its last synchronised snapshot
    dirtyTotal: n(s.dirtyTotal), readyDirty: n(s.dirtyTotal), lateMarks: 0, backfillMarks: 0,
    oldestReadyAt: oldest, oldestDirtyAt: oldest, oldestReadyHours: oldest ? (now - Date.parse(oldest)) / 3_600_000 : null,
    backfillBoundary: null, backfillComplete: !!s.backfillComplete, backfillEnqueuedFrom: null, rawPurgedBefore: iso(s.rawPurgedBefore),
    aggregationVersion: 1, lastSuccessAt: last, lastSuccessAgeHours: last ? (now - Date.parse(last)) / 3_600_000 : null,
    lastRuns: [] as { task: string; status: string; startedAt: string; finishedAt: string | null; items: number; failed: boolean }[],
    recentRuns: [] as { id: number; task: string; status: string; startedAt: string; finishedAt: string | null; items: number }[],
    tenancy: { households: n(s.households), householdsFailing: n(s.householdsFailing), lastPassAt: iso(s.lastPassAt) },
  };
}

// ---------------------------------------------------------------- tenancy infrastructure (Phase 4.5)
/** Infrastructure section: registry states, jobs, projection freshness and storage. Household
 *  references only: no database names, logins, credentials or connection strings. */
export async function tenancyInfrastructure(u: CurrentUser) {
  assertSystemAdmin(u);
  const [[o], rows] = await Promise.all([
    asUser(u.id, (tx) => tx`select public.platform_tenancy_overview() o`),
    asUser(u.id, (tx) => tx`select * from public.platform_tenant_freshness()`),
  ]);
  const overview = o!.o as Record<string, unknown>;
  return {
    mode: String(overview.mode ?? "shared") as "shared" | "database",
    configuredMode: databaseTenancy() ? "database" : "shared",
    expectedSchemaVersion: n(overview.expectedSchemaVersion),
    registry: overview.registry as Record<string, number>, jobs: overview.jobs as Record<string, number>,
    oldestPendingJob: iso(overview.oldestPendingJob), sync: overview.sync as Record<string, unknown>,
    storage: overview.storage as Record<string, unknown>, credentialKeys: overview.credentialKeys as Record<string, number>,
    pools: databaseTenancy() ? tenantPoolStats() : null,
    households: rows.map((r) => ({
      ref: r.household_ref as string, demonstration: r.is_demonstration as boolean, archived: r.archived as boolean,
      status: (r.registry_status as string | null) ?? "unregistered", schemaVersion: (r.schema_version as number | null) ?? null,
      readyAt: iso(r.ready_at), syncedAt: iso(r.synced_at), syncState: r.sync_state as "fresh" | "stale" | "missing" | "not_applicable",
      failures: n(r.maintenance_failures), errorCode: (r.last_error_code as string | null) ?? null,
      databaseBytes: r.database_bytes === null ? null : Number(r.database_bytes),
    })),
  };
}
export type TenancyInfrastructure = Awaited<ReturnType<typeof tenancyInfrastructure>>;

function tenantPoolStats() {
  const s = tenantPools().stats();
  return { cachedPools: s.cachedPools, activePools: s.activePools, inFlight: s.inFlight, waiting: s.waiting, evictions: s.evictions,
    saturationEvents: s.saturationEvents, connectionFailures: s.connectionFailures, backoffTenants: s.backoffTenants,
    limits: { perTenant: s.limits.perTenant, maxPools: s.limits.maxPools, globalMax: s.limits.globalMax } };
}

// ---------------------------------------------------------------- platform activity
export const ACTIVITY_CATEGORIES = ["all", "platform", "devices", "maintenance", "denied"] as const;
export type PlatformActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];
const SAFE_DETAIL_KEYS = ["code", "result", "deleted", "days", "reason", "dataset", "rollups_deleted", "blocked_unsummarised", "rows", "format", "range", "path"];

/** Platform operational events only: rows without a household and outside private sign-in
 *  security (auth.*). Household activity stays with the household administrator. Keyset-paged. */
export async function platformActivity(u: CurrentUser, q: { category?: string; from?: Date | null; to?: Date | null; search?: string; cursor?: { at: string; id: number } | null }) {
  assertSystemAdmin(u);
  const category = (ACTIVITY_CATEGORIES as readonly string[]).includes(q.category ?? "") ? (q.category as PlatformActivityCategory) : "all";
  const search = (q.search ?? "").toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 40);
  return asUser(u.id, async (tx) => {
    const cat = category === "platform" ? tx`and a.action like 'platform.%'`
      : category === "devices" ? tx`and a.action like 'device.%'`
      : category === "maintenance" ? tx`and (a.action like 'retention.%' or a.action like 'maintenance.%')`
      : category === "denied" ? tx`and a.outcome = 'rejected'` : tx``;
    const rows = await tx`select a.id, a.action, a.outcome, a.actor_type, a.actor_id, a.target_type, a.target_id, a.details, a.created_at
      from public.audit_logs a
      where a.household_id is null and a.action not like 'auth.%' ${cat}
        ${q.from ? tx`and a.created_at >= ${q.from}` : tx``} ${q.to ? tx`and a.created_at < ${q.to}` : tx``}
        ${search ? tx`and a.action like ${"%" + search + "%"}` : tx``}
        ${q.cursor ? tx`and (a.created_at, a.id) < (${q.cursor.at}::timestamptz, ${q.cursor.id})` : tx``}
      order by a.created_at desc, a.id desc limit 31`;
    const items = rows.slice(0, 30).map((r) => ({
      id: Number(r.id), action: r.action as string, outcome: r.outcome as "ok" | "rejected", at: iso(r.created_at)!,
      actor: r.actor_type === "user" ? (r.actor_id === u.id ? "you" : `user ${String(r.actor_id ?? "").slice(0, 8)}…`) : (r.actor_type as string),
      target: r.target_type ? `${r.target_type}${r.target_id ? ` ${String(r.target_id).slice(0, 8)}…` : ""}` : "",
      details: Object.fromEntries(Object.entries((r.details ?? {}) as Record<string, unknown>).filter(([k, v]) => SAFE_DETAIL_KEYS.includes(k) && ["string", "number", "boolean"].includes(typeof v))
        .map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 80) : v])),
    }));
    const last = items.at(-1);
    return { category, search, items, next: rows.length > 30 && last ? { at: last.at, id: last.id } : null };
  });
}

/** Records a platform event (report generated, export, access denied, ...). Never stores secrets:
 *  `details` must already be safe (counts, codes, dataset names). */
export async function platformAudit(actorId: string | null, action: `platform.${string}` | `device.${string}`, details: Record<string, string | number | boolean> = {},
  outcome: "ok" | "rejected" = "ok", target?: { type: string; id: string }) {
  await asService((tx) => tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id, outcome, details)
    values (${actorId}, ${actorId ? "user" : "system"}, ${action}, ${target?.type ?? null}, ${target?.id ?? null}, ${outcome}, ${tx.json(details)})`);
}

// ---------------------------------------------------------------- health
const started = Date.now();
function appVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version as string; } catch { return null; }
}
function buildId() {
  try { return fs.readFileSync(path.join(process.cwd(), process.env.NEXT_DIST_DIR ?? ".next", "BUILD_ID"), "utf8").trim().slice(0, 40); } catch { return null; }
}

export async function systemHealth(u: CurrentUser) {
  assertSystemAdmin(u);
  const t0 = performance.now();
  let dbOk = true, latencyMs: number | null = null, info: Record<string, unknown> | null = null, identity: Awaited<ReturnType<typeof connectionIdentity>> | null = null;
  try {
    await asUser(u.id, (tx) => tx`select 1`);
    latencyMs = Math.round((performance.now() - t0) * 10) / 10;
    const [r] = await asUser(u.id, (tx) => tx`select public.platform_database_info() i`);
    info = r!.i as Record<string, unknown>;
    identity = await connectionIdentity();
  } catch { dbOk = false; }
  return {
    measuredAt: new Date().toISOString(),
    database: { reachable: dbOk, latencyMs, info, identity },
    app: { version: appVersion(), buildId: buildId(), processUptimeS: Math.round((Date.now() - started) / 1000), nodeVersion: process.version,
      authMode: process.env.AUTH_MODE === "supabase" ? "supabase" : "local", pushConfigured: pushReady(), cronConfigured: !!process.env.CRON_SECRET,
      rollupsEnabled: process.env.ANALYTICS_ROLLUPS !== "off", rawRetentionDays: RAW_RETENTION_DAYS, environment: process.env.NODE_ENV ?? "development" },
  };
}

// ---------------------------------------------------------------- insights
export async function platformSnapshot(u: CurrentUser, range: AnalyticsRange) {
  const [overview, rollup, health, notif, fw, fleet, research] = await Promise.all([
    platformOverview(u), rollupStatus(u), systemHealth(u),
    notificationHealth(u, range), firmwareInventory(u), fleetConnectivity(u, range).catch(() => null), researchSummary(u, range).catch(() => null),
  ]);
  const snap: PlatformSnapshot = {
    overview: { physicalDisconnected: overview.physicalDisconnected!, physicalNeverReported: overview.physicalNeverReported!, physicalUnpaired: overview.physicalUnpaired!,
      physicalSensorFault: overview.physicalSensorFault!, physicalConnected: overview.physicalConnected!, physicalPaired: overview.physicalPaired! },
    rollup: { readyDirty: rollup.readyDirty, oldestReadyHours: rollup.oldestReadyHours, lastSuccessAgeHours: rollup.lastSuccessAgeHours, backfillComplete: rollup.backfillComplete,
      neverRun: rollup.lastSuccessAt === null, oldestDirtyAgeDays: rollup.oldestReadyAt ? (Date.now() - Date.parse(rollup.oldestReadyAt)) / 86_400_000 : null, rawRetentionDays: RAW_RETENTION_DAYS },
    push: { configured: notif.configured, attempts7d: notif.push.attempts, failed7d: notif.push.failed },
    firmwareUnknown: fw.filter((f) => f.kind === "physical" && !f.firmware).reduce((a, f) => a + f.devices, 0),
    fleet: fleet ? { repeatedInterruptions: fleet.fleet.repeatedInterruptions, pendingPct: fleet.fleet.pendingPct, devices: fleet.fleet.devices } : null,
    research: research ? { eligibleReadings: Number(research.eligible.readings), validGasPct: research.quality.validGasPct } : null,
    db: { superuser: !!health.database.identity?.superuser, bypassRls: !!health.database.identity?.bypassRls },
  };
  return { overview, rollup, health, notifications: notif, firmware: fw, fleet, research, insights: platformInsights(snap) };
}
export type PlatformSnapshotResult = Awaited<ReturnType<typeof platformSnapshot>>;

// ---------------------------------------------------------------- Phase 5: safety readiness (aggregates only)
/** Counts below this are hidden (small-cohort privacy): a platform total of 1-4 people can identify them. */
export const SMALL_COHORT = 5;
const suppress = (n: number) => (n > 0 && n < SMALL_COHORT ? null : n);
/** Platform-wide preparedness totals for system administrators: no household, person, endpoint or family
 *  response is returned, and one control-plane query only (no fan-out across household databases). */
export async function platformSafetyReadiness(u: CurrentUser) {
  assertSystemAdmin(u);
  const [r] = await asUser(u.id, (tx) => tx`select * from public.platform_safety_readiness()`);
  return {
    usersWithPush: suppress(r!.users_with_push as number), subscriptions: suppress(r!.active_subscriptions as number),
    usersPractised: suppress(r!.users_practised as number), completions: suppress(r!.practice_completions as number),
    checklistStarted: suppress(r!.users_checklist_started as number),
  };
}
