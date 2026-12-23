import "server-only";
import { createHash } from "node:crypto";
import { asService, asUser } from "./db";
import type { CurrentUser } from "./auth";
import { AppError } from "./errors";
import { deriveFeatures, driftPerDay } from "@/lib/domain/features";

/** Household identities are shown to engineers only as a short one-way reference. */
export const householdRef = (id: string | null) => (id ? "H-" + createHash("sha256").update(id).digest("hex").slice(0, 8) : null);
const mask = (id: string | null) => (id ? id.slice(0, 8) + "…" : "system");

function assertSys(u: CurrentUser) { if (u.systemRole !== "system_admin") throw new AppError("FORBIDDEN", 403); }

export async function sysOverview(u: CurrentUser) {
  assertSys(u);
  const r = await asUser(u.id, async (tx) => {
    const [d] = await tx`select count(*) filter (where kind = 'physical')::int phys, count(*) filter (where kind = 'virtual')::int virt,
        count(*) filter (where kind = 'physical' and last_seen_at > now() - interval '90 seconds')::int online,
        count(*) filter (where kind = 'physical' and state = 'active' and (last_seen_at is null or last_seen_at <= now() - interval '90 seconds'))::int offline
      from public.devices where state <> 'revoked'`;
    const [a] = await tx`select count(*) filter (where type = 'POSSIBLE_LEAK')::int leaks, count(*) filter (where type = 'SENSOR_FAULT')::int faults,
        count(*) filter (where is_simulation)::int sim from public.alert_events where status = 'active'`;
    const [t] = await tx`select count(*)::int n from public.sensor_readings where received_at > now() - interval '24 hours'`;
    const [s] = await tx`select count(*)::int n from public.simulation_readings r join public.simulation_sessions s on s.id = r.session_id where r.sampled_at > now() - interval '24 hours'`;
    const [n] = await tx`select count(*) filter (where status = 'sent')::int sent, count(*) filter (where status = 'failed')::int failed,
        count(*) filter (where status = 'skipped')::int skipped from public.notification_logs where channel = 'push' and created_at > now() - interval '7 days'`;
    return { devices: d, alerts: a, readings24h: t!.n, simReadings24h: s!.n, push: n };
  });
  const [size] = await asService((tx) => tx`select pg_database_size(current_database())::bigint as b`);
  const bytes = Number(size!.b);
  return { ...r, dbBytes: bytes, freeTierBytes: 500 * 1024 * 1024, dbPercent: Math.round((bytes / (500 * 1024 * 1024)) * 1000) / 10 };
}

export async function sysDevices(u: CurrentUser) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const rows = await tx`select d.id, d.serial, d.name, d.kind, d.state, d.household_id, d.firmware_version, d.last_seen_at, d.valve_hardware_validated,
        s.uptime_s, s.rssi_dbm, s.mq6_valid, s.mq2_valid, s.dht22_valid, s.sample_interval_ms, s.comm_errors, s.warming_up, s.local_warning,
        s.mq6_baseline, s.mq2_baseline, s.mq6_threshold, s.mq2_threshold, s.valve_mode, s.valve_reported, s.system_status,
        (select count(*)::int from public.sensor_readings r where r.device_id = d.id and r.sampled_at > now() - interval '24 hours'
           and (r.mq6_adc >= 4090 or r.mq2_adc >= 4090 or r.mq6_adc <= 5 or r.mq2_adc <= 5)) as saturation_24h,
        (select count(*)::int from public.sensor_readings r where r.device_id = d.id and r.sampled_at > now() - interval '24 hours'
           and exists (select 1 from unnest(r.quality_flags) f where f like 'gap_%')) as gaps_24h
      from public.devices d left join public.device_status s on s.device_id = d.id
      where d.state <> 'revoked' order by d.kind, d.created_at`;
    return rows.map((r) => ({
      id: r.id as string, serial: r.serial as string, name: r.name as string, kind: r.kind as string, state: r.state as string,
      householdRef: householdRef(r.household_id), firmware: r.firmware_version as string | null,
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null, uptimeS: r.uptime_s === null ? null : Number(r.uptime_s),
      rssi: r.rssi_dbm as number | null, valid: { mq6: r.mq6_valid, mq2: r.mq2_valid, dht: r.dht22_valid },
      intervalMs: r.sample_interval_ms as number | null, commErrors: r.comm_errors as number | null, warmingUp: r.warming_up, localWarning: r.local_warning,
      baselines: { mq6: r.mq6_baseline, mq2: r.mq2_baseline }, thresholds: { mq6: r.mq6_threshold, mq2: r.mq2_threshold },
      valveMode: r.valve_mode as string | null, valveReported: r.valve_reported as string | null, valveValidated: r.valve_hardware_validated as boolean,
      saturation24h: r.saturation_24h as number, gaps24h: r.gaps_24h as number, status: r.system_status as string | null,
    }));
  });
}

/** Raw readings for live telemetry and analysis. Physical devices read sensor_readings; the
 *  lab virtual device reads its latest simulation session. Sources are never mixed. */
export async function sysReadings(u: CurrentUser, deviceId: string, minutes: number, limit = 600) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const [d] = await tx`select id, kind, household_id from public.devices where id = ${deviceId}`;
    if (!d) throw new AppError("NOT_FOUND", 404);
    if (d.kind === "physical") {
      const rows = await tx`select sampled_at, mq6_adc, mq2_adc, temperature_celsius, humidity_percent, ir_detected,
          mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold, mq6_valid, mq2_valid, dht22_valid,
          red_led_state, green_led_state, blue_led_state, buzzer_state, relay_state, system_status, sensor_uptime_s, data_source, quality_flags
        from public.sensor_readings where device_id = ${deviceId} and sampled_at > now() - make_interval(mins => ${minutes})
        order by sampled_at desc limit ${limit}`;
      return { source: "REAL" as const, rows: rows.reverse().map(mapReal) };
    }
    if (d.household_id) throw new AppError("FORBIDDEN", 403); // household virtual devices are not engineering data
    const rows = await tx`select r.sampled_at, r.mq6_adc, r.mq2_adc, r.temperature_celsius, r.humidity_percent, r.ir_detected,
        r.mq6_valid, r.mq2_valid, r.dht22_valid, r.warning, r.data_source
      from public.simulation_readings r where r.session_id = (select id from public.simulation_sessions where device_id = ${deviceId} order by started_at desc limit 1)
      order by r.step desc limit ${limit}`;
    return { source: "SIMULATED" as const, rows: rows.reverse().map((r) => ({
      at: new Date(r.sampled_at).toISOString(), mq6: r.mq6_adc, mq2: r.mq2_adc, t: num(r.temperature_celsius), h: num(r.humidity_percent), ir: r.ir_detected,
      mq6Baseline: 239, mq2Baseline: 775, mq6Threshold: 339, mq2Threshold: 1007, mq6Valid: r.mq6_valid, mq2Valid: r.mq2_valid, dhtValid: r.dht22_valid,
      leds: null, buzzer: null, relay: null, status: r.warning ? "WARNING" : "NORMAL", uptime: null, dataSource: r.data_source as string, flags: [] as string[],
    })) };
  });
}
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
function mapReal(r: Record<string, unknown>) {
  return {
    at: new Date(r.sampled_at as string).toISOString(), mq6: r.mq6_adc as number | null, mq2: r.mq2_adc as number | null,
    t: num(r.temperature_celsius), h: num(r.humidity_percent), ir: r.ir_detected as boolean | null,
    mq6Baseline: r.mq6_baseline as number | null, mq2Baseline: r.mq2_baseline as number | null,
    mq6Threshold: r.mq6_threshold as number | null, mq2Threshold: r.mq2_threshold as number | null,
    mq6Valid: r.mq6_valid as boolean, mq2Valid: r.mq2_valid as boolean, dhtValid: r.dht22_valid as boolean,
    leds: { r: r.red_led_state, g: r.green_led_state, b: r.blue_led_state }, buzzer: r.buzzer_state as boolean | null, relay: r.relay_state as boolean | null,
    status: r.system_status as string | null, uptime: num(r.sensor_uptime_s), dataSource: r.data_source as string, flags: r.quality_flags as string[],
  };
}

export async function sysAnalysis(u: CurrentUser, deviceId: string, minutes: number) {
  const { source, rows } = await sysReadings(u, deviceId, minutes, 2000);
  const step = Math.max(1, Math.ceil(rows.length / 400)); // downsample for charts
  const sampled = rows.filter((_, i) => i % step === 0);
  const feats = deriveFeatures(sampled.map((r) => ({ at: r.at, mq6: r.mq6, mq2: r.mq2, t: r.t, h: r.h, mq6Baseline: r.mq6Baseline, mq2Baseline: r.mq2Baseline })));
  const cal = await asUser(u.id, (tx) => tx`select recorded_at, mq6_baseline, mq2_baseline from public.calibration_history where device_id = ${deviceId} order by recorded_at`);
  return {
    source, count: rows.length,
    series: sampled.map((r, i) => ({ ...r, ...feats[i] })),
    drift: {
      mq6: driftPerDay(cal.map((c) => ({ at: new Date(c.recorded_at).toISOString(), v: c.mq6_baseline as number }))),
      mq2: driftPerDay(cal.map((c) => ({ at: new Date(c.recorded_at).toISOString(), v: c.mq2_baseline as number }))),
      calibrations: cal.length,
    },
  };
}

export async function sysEvents(u: CurrentUser) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const byType = await tx`select type, is_simulation, count(*)::int n,
        round(avg(extract(epoch from (coalesce(resolved_at, now()) - started_at))) filter (where type = 'POSSIBLE_LEAK'))::int as avg_s
      from public.alert_events where started_at > now() - interval '7 days' group by 1, 2 order by 1`;
    const perDay = await tx`select (started_at at time zone 'Asia/Kolkata')::date::text as day, count(*) filter (where not is_simulation)::int as real,
        count(*) filter (where is_simulation)::int as sim from public.alert_events where type = 'POSSIBLE_LEAK' and started_at > now() - interval '7 days' group by 1 order by 1`;
    const cmd = await tx`select is_simulation, status, count(*)::int n,
        round(avg(extract(epoch from (acknowledged_at - requested_at)))::numeric, 1)::float avg_s,
        round((percentile_cont(0.95) within group (order by extract(epoch from (acknowledged_at - requested_at))))::numeric, 1)::float p95_s
      from public.device_commands where requested_at > now() - interval '7 days' group by 1, 2 order by 1, 2`;
    const notif = await tx`select channel, status, count(*)::int n from public.notification_logs where created_at > now() - interval '7 days' group by 1, 2 order by 1, 2`;
    return { byType, perDay, commands: cmd, notifications: notif };
  });
}

export async function sysSessions(u: CurrentUser) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const rows = await tx`select s.id, s.name, s.device_id, d.serial, s.interval_ms, s.software_leak_simulation, s.notes, s.keep_high_resolution,
        s.started_at, s.ended_at, (select count(*)::int from public.sensor_readings r where r.session_id = s.id) as records,
        (select count(*)::int from public.sensor_readings r where r.session_id = s.id and (not r.mq6_valid or not r.mq2_valid or cardinality(r.quality_flags) > 0)) as flagged
      from public.test_sessions s join public.devices d on d.id = s.device_id order by s.started_at desc limit 50`;
    return rows.map((r) => ({
      id: r.id as string, name: r.name as string, deviceId: r.device_id as string, serial: r.serial as string, intervalMs: r.interval_ms as number,
      softwareSim: r.software_leak_simulation as boolean, notes: r.notes as string | null, keep: r.keep_high_resolution as boolean,
      startedAt: new Date(r.started_at).toISOString(), endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
      records: r.records as number, quality: r.records ? Math.round((1 - r.flagged / r.records) * 1000) / 10 : null,
    }));
  });
}

export async function sysAudit(u: CurrentUser, rejectedOnly: boolean) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const rows = await tx`select id, actor_id, actor_type, household_id, action, target_type, target_id, outcome, details, created_at
      from public.audit_logs where (${!rejectedOnly} or outcome = 'rejected') order by created_at desc limit 200`;
    return rows.map((r) => ({
      id: Number(r.id), actor: `${r.actor_type}:${mask(r.actor_id)}`, household: householdRef(r.household_id), action: r.action as string,
      target: r.target_type ? `${r.target_type}:${mask(r.target_id)}` : "", outcome: r.outcome as string,
      // never surface emails, tokens or secrets: keep a small allow-list of detail keys
      details: Object.fromEntries(Object.entries((r.details ?? {}) as Record<string, unknown>).filter(([k]) =>
        ["code", "simulation", "scenario", "mode", "seed", "result", "valve_mode", "email_domain", "deleted", "days", "software_simulation", "reason"].includes(k))),
      at: new Date(r.created_at).toISOString(),
    }));
  });
}

export async function sysModels(u: CurrentUser) {
  assertSys(u);
  return asUser(u.id, async (tx) => {
    const models = await tx`select id, name, version, algorithm, features, training_config, provenance, metrics, limitations, created_at
      from public.model_registry order by created_at desc limit 10`;
    const out = [];
    for (const m of models) {
      const preds = await tx`select sampled_at, anomaly_score, is_anomaly, cluster, features from public.model_predictions
        where model_id = ${m.id} order by sampled_at limit 1500`;
      out.push({
        id: m.id as string, name: m.name as string, version: m.version as string, algorithm: m.algorithm as string,
        features: m.features as string[], training_config: m.training_config as Record<string, unknown>, provenance: m.provenance as Record<string, unknown>,
        metrics: m.metrics as Record<string, unknown>, limitations: m.limitations as string,
        created_at: new Date(m.created_at).toISOString(), predictions: preds.map((p) => ({
        at: new Date(p.sampled_at).toISOString(), score: p.anomaly_score as number | null, anomaly: p.is_anomaly as boolean | null,
        cluster: p.cluster as number | null, f: p.features as Record<string, number>,
      })) });
    }
    return out;
  });
}
