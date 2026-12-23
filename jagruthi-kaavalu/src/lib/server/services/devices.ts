import "server-only";
import type { NextRequest } from "next/server";
import { asService, type Tx } from "../db";
import { AppError } from "../errors";
import { pairingCode, randomToken, safeEqual, sha256 } from "../crypto";
import { rateLimit } from "../ratelimit";
import type { Telemetry } from "@/lib/schemas/device";
import { openAlert, resolveAlert } from "./alerts";
import { notifyAlert } from "./notifications";
import { databaseTenancy } from "../tenancy/household";
import { isExperimentalOnly } from "@/lib/domain/experimental-detection";

export type DeviceCtx = { id: string; householdId: string | null; kind: "physical" | "virtual"; state: string; serial: string };

/** Authorization: Bearer <device-uuid>.<secret>. The device UUID alone is never a secret. */
export async function authenticateDevice(req: NextRequest): Promise<DeviceCtx> {
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Bearer ([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,128})$/);
  if (!m) throw new AppError("DEVICE_UNAUTHORIZED", 401);
  const [, id, secret] = m;
  await rateLimit(`dev:${id}`, 120, 60);
  const [row] = await asService((tx) => tx`
    select d.id, d.household_id, d.kind, d.state, d.serial, c.secret_hash
    from public.devices d join public.device_credentials c on c.device_id = d.id and c.revoked_at is null
    where d.id = ${id!}`);
  if (!row || !safeEqual(row.secret_hash, sha256(secret!)) || row.state === "revoked" || row.kind !== "physical") {
    throw new AppError("DEVICE_UNAUTHORIZED", 401);
  }
  return { id: row.id, householdId: row.household_id, kind: row.kind, state: row.state, serial: row.serial };
}

/** System admin provisioning of a physical unit. The secret is shown exactly once. */
export async function provisionDevice(actorId: string, name: string) {
  const secret = randomToken(32);
  const serial = "JK-" + randomToken(8).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 8).padEnd(6, "X");
  const code = pairingCode();
  const device = await asService(async (tx) => {
    const [d] = await tx`insert into public.devices (serial, kind, name) values (${serial}, 'physical', ${name}) returning id, serial`;
    await tx`insert into public.device_credentials (device_id, secret_hash) values (${d!.id}, ${sha256(secret)})`;
    await tx`insert into public.device_status (device_id) values (${d!.id})`;
    await tx`insert into public.device_pairing_tokens (device_id, code_hash, expires_at)
      values (${d!.id}, ${sha256(code)}, now() + interval '24 hours')`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id)
      values (${actorId}, 'user', 'device.provision', 'device', ${d!.id})`;
    return d!;
  });
  return { deviceId: device.id as string, serial: device.serial as string, secret, pairingCode: code, pairingExpiresHours: 24 };
}

export async function rotateDeviceSecret(actorId: string, deviceId: string, confirmPaired = false) {
  const secret = randomToken(32);
  await asService(async (tx) => {
    const [d] = await tx`select household_id, kind, state from public.devices where id = ${deviceId} for update`;
    if (!d || d.kind !== "physical" || d.state === "revoked") throw new AppError("NOT_FOUND", 404);
    // Phase 4: rotating a paired device's secret stops the household's monitoring until the unit is
    // re-flashed, so it requires an explicit confirmation (audited either way).
    if (d.household_id && !confirmPaired) throw new AppError("CONFIRMATION_REQUIRED", 409);
    await tx`update public.device_credentials set revoked_at = now() where device_id = ${deviceId} and revoked_at is null`;
    await tx`insert into public.device_credentials (device_id, secret_hash) values (${deviceId}, ${sha256(secret)})`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id, details)
      values (${actorId}, 'user', 'device.rotate_secret', 'device', ${deviceId}, ${tx.json({ result: d.household_id ? "paired" : "unpaired" })})`;
  });
  return secret;
}

/** Phase 4: a system administrator re-issues the single-use pairing code of an UNPAIRED physical
 *  device (any unused code stops working). Returned once; only its SHA-256 digest is stored. */
export async function reissuePairingCode(actorId: string, deviceId: string) {
  const code = pairingCode();
  await asService(async (tx) => {
    const [d] = await tx`select household_id, kind, state from public.devices where id = ${deviceId} for update`;
    if (!d || d.kind !== "physical" || d.state === "revoked") throw new AppError("NOT_FOUND", 404);
    if (d.household_id) throw new AppError("DEVICE_ALREADY_PAIRED", 409);
    await tx`update public.device_pairing_tokens set consumed_at = now() where device_id = ${deviceId} and consumed_at is null`;
    await tx`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${deviceId}, ${sha256(code)}, now() + interval '24 hours')`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id) values (${actorId}, 'user', 'device.pairing_code_reissued', 'device', ${deviceId})`;
  });
  return { pairingCode: code, expiresHours: 24 };
}

/** Phase 4: decommissions an UNPAIRED physical device (credential and pairing codes revoked). Paired
 *  devices are refused: that would silently stop a household's monitoring. Irreversible. */
export async function decommissionDevice(actorId: string, deviceId: string) {
  await asService(async (tx) => {
    const [d] = await tx`select household_id, kind, state from public.devices where id = ${deviceId} for update`;
    if (!d || d.kind !== "physical" || d.state === "revoked") throw new AppError("NOT_FOUND", 404);
    if (d.household_id) throw new AppError("DEVICE_ALREADY_PAIRED", 409);
    await tx`update public.devices set state = 'revoked' where id = ${deviceId}`;
    await tx`update public.device_credentials set revoked_at = now() where device_id = ${deviceId} and revoked_at is null`;
    await tx`update public.device_pairing_tokens set consumed_at = now() where device_id = ${deviceId} and consumed_at is null`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id) values (${actorId}, 'user', 'device.decommission', 'device', ${deviceId})`;
  });
}

/** Short-lived pairing code requested by an unpaired device (button press / serial "P"). */
export async function issuePairingCode(device: DeviceCtx, ttlMinutes = 10) {
  if (device.householdId) throw new AppError("DEVICE_ALREADY_PAIRED", 409);
  const code = pairingCode();
  await asService(async (tx) => {
    await tx`update public.device_pairing_tokens set consumed_at = now() where device_id = ${device.id} and consumed_at is null`;
    await tx`insert into public.device_pairing_tokens (device_id, code_hash, expires_at)
      values (${device.id}, ${sha256(code)}, now() + make_interval(mins => ${ttlMinutes}))`;
  });
  return { code, expiresInSeconds: ttlMinutes * 60 };
}

function resolveTimestamp(r: Telemetry["readings"][number], batchUptime: number, receivedAt: number) {
  const fromUptime = receivedAt - (batchUptime - r.uptime_ms);
  if (r.ts && r.ts <= receivedAt + 120_000 && r.ts >= receivedAt - 86_400_000 && Math.abs(r.ts - fromUptime) < 300_000) {
    return { at: new Date(r.ts), flag: null };
  }
  return { at: new Date(fromUptime), flag: r.ts ? "clock_suspect" : "time_from_uptime" };
}

/** Batch ingestion: validates, dedupes on (device, boot, seq), flags gaps and clock issues,
 *  and reconciles device-reported warning state into alerts.
 *  Phase 4.5: in database tenancy mode the readings, status and alerts are written to the household's
 *  own database (tenancy/devices.ts); the response (the device's acknowledgement) is only produced after
 *  that transaction committed. */
export async function ingestTelemetry(device: DeviceCtx, t: Telemetry) {
  if (databaseTenancy()) {
    const { ingestTelemetryTenant } = await import("../tenancy/devices");
    return ingestTelemetryTenant(device, t);
  }
  const receivedAt = Date.now();
  const result = await asService(async (tx) => {
    const r = await ingestInto(tx, device, t, receivedAt, {});
    await tx`update public.devices set last_seen_at = now(), firmware_version = ${t.firmware_version} where id = ${device.id}`;
    return r;
  });
  for (const a of result.opened) {
    if (device.householdId) await notifyAlert({ householdId: device.householdId, alertId: a.id, type: a.type, isSimulation: !!a.software, experimental: !!a.experimental });
  }
  return { inserted: result.inserted, duplicates: result.duplicates, gaps: result.gaps };
}

/** Database mode: a reading is attributed to the household only if it was sampled no earlier than the
 *  pairing instant minus this tolerance. Sample times are reconstructed from device uptime, so they carry
 *  upload latency and clock uncertainty (the same order as resolveTimestamp's tolerances); readings
 *  clearly older than the assignment are quarantined as 'before_assignment'. */
export const PAIRING_GRACE_MS = 60_000;

export type IngestOpts = {
  /** database mode: the control plane's assignment generation, stored with every reading */
  generation?: number;
  /** database mode: readings sampled before this instant are quarantined (not attributable) */
  pairedAt?: Date | null;
};

/** The ingestion core shared by both storage modes. `tx` is the shared database (shared mode) or the
 *  household's own database (database mode); the SQL is identical because the household database keeps
 *  the same table definitions. */
export async function ingestInto(tx: Tx, device: DeviceCtx, t: Telemetry, receivedAt: number, opts: IngestOpts) {
  const source = t.software_simulation ? "REAL_DURING_SOFTWARE_SIM" : "REAL";
  const [st] = await tx`select boot_id, last_sequence from public.device_status where device_id = ${device.id} for update`;
  let lastSeq: number | null = st && st.boot_id === t.boot_id && st.last_sequence !== null ? Number(st.last_sequence) : null;
  let inserted = 0, duplicates = 0, gaps = 0, quarantined = 0;
  const sorted = [...t.readings].sort((a, b) => a.seq - b.seq);
  const expConfig = t.experimental ? tx.json({ mq6: t.experimental.mq6, mq2: t.experimental.mq2, mq6_clear: t.experimental.mq6_clear,
    mq2_clear: t.experimental.mq2_clear, temp_c: t.experimental.temp_c, warmup_s: t.experimental.warmup_s }) : null;
  for (const r of sorted) {
    const flags: string[] = [];
    const { at, flag } = resolveTimestamp(r, t.uptime_ms, receivedAt);
    if (opts.pairedAt && at.getTime() < opts.pairedAt.getTime() - PAIRING_GRACE_MS) {
      const q = await tx`insert into public.telemetry_quarantine (device_id, boot_id, sequence_number, sampled_at, reason, assignment_generation)
        values (${device.id}, ${t.boot_id}, ${r.seq}, ${at}, 'before_assignment', ${opts.generation ?? null})
        on conflict (device_id, boot_id, sequence_number) do nothing`;
      if (q.count === 0) duplicates++; else quarantined++;
      continue;
    }
    if (flag) flags.push(flag);
    if (lastSeq !== null && r.seq > lastSeq + 1) { flags.push(`gap_${r.seq - lastSeq - 1}`); gaps++; }
    if (t.warming_up) flags.push("warming_up");
    const res = opts.generation === undefined ? await tx`
      insert into public.sensor_readings (household_id, device_id, session_id, boot_id, sequence_number, sampled_at,
        mq6_adc, mq2_adc, temperature_celsius, humidity_percent, ir_detected,
        mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold,
        red_led_state, green_led_state, blue_led_state, buzzer_state, relay_state, system_status,
        mq6_valid, mq2_valid, dht22_valid, sensor_uptime_s, firmware_version, data_source, quality_flags,
        blue_led_mode, high_reading_count, high_reading_required, baseline_ready,
        exp_enabled, exp_ready, exp_alarm, exp_high_count, exp_high_required, exp_temp_support, exp_config)
      values (${device.householdId}, ${device.id}, ${t.session_id ?? null}, ${t.boot_id}, ${r.seq}, ${at},
        ${r.mq6}, ${r.mq2}, ${r.t}, ${r.h}, ${r.ir},
        ${t.baselines.mq6}, ${t.baselines.mq2}, ${t.thresholds.mq6}, ${t.thresholds.mq2},
        ${r.leds?.r ?? null}, ${r.leds?.g ?? null}, ${r.leds?.b ?? null}, ${r.buzzer ?? null}, ${r.relay ?? null}, ${r.status ?? null},
        ${r.mq6_valid}, ${r.mq2_valid}, ${r.dht_valid}, ${Math.floor(r.uptime_ms / 1000)}, ${t.firmware_version}, ${source}, ${flags},
        ${r.blue_mode ?? null}, ${r.high_count ?? null}, ${r.high_required ?? null}, ${r.baseline_ready ?? null},
        ${r.exp?.enabled ?? null}, ${r.exp?.ready ?? null}, ${r.exp?.alarm ?? null}, ${r.exp?.count ?? null},
        ${r.exp ? t.experimental?.required ?? null : null}, ${r.exp?.temp_support ?? null}, ${expConfig})
      on conflict (device_id, boot_id, sequence_number) do nothing` : await tx`
      insert into public.sensor_readings (household_id, device_id, session_id, boot_id, sequence_number, sampled_at,
        mq6_adc, mq2_adc, temperature_celsius, humidity_percent, ir_detected,
        mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold,
        red_led_state, green_led_state, blue_led_state, buzzer_state, relay_state, system_status,
        mq6_valid, mq2_valid, dht22_valid, sensor_uptime_s, firmware_version, data_source, quality_flags, assignment_generation,
        blue_led_mode, high_reading_count, high_reading_required, baseline_ready,
        exp_enabled, exp_ready, exp_alarm, exp_high_count, exp_high_required, exp_temp_support, exp_config)
      values (${device.householdId}, ${device.id}, ${t.session_id ?? null}, ${t.boot_id}, ${r.seq}, ${at},
        ${r.mq6}, ${r.mq2}, ${r.t}, ${r.h}, ${r.ir},
        ${t.baselines.mq6}, ${t.baselines.mq2}, ${t.thresholds.mq6}, ${t.thresholds.mq2},
        ${r.leds?.r ?? null}, ${r.leds?.g ?? null}, ${r.leds?.b ?? null}, ${r.buzzer ?? null}, ${r.relay ?? null}, ${r.status ?? null},
        ${r.mq6_valid}, ${r.mq2_valid}, ${r.dht_valid}, ${Math.floor(r.uptime_ms / 1000)}, ${t.firmware_version}, ${source}, ${flags}, ${opts.generation},
        ${r.blue_mode ?? null}, ${r.high_count ?? null}, ${r.high_required ?? null}, ${r.baseline_ready ?? null},
        ${r.exp?.enabled ?? null}, ${r.exp?.ready ?? null}, ${r.exp?.alarm ?? null}, ${r.exp?.count ?? null},
        ${r.exp ? t.experimental?.required ?? null : null}, ${r.exp?.temp_support ?? null}, ${expConfig})
      on conflict (device_id, boot_id, sequence_number) do nothing`;
    if (res.count === 0) duplicates++; else inserted++;
    lastSeq = lastSeq === null ? r.seq : Math.max(lastSeq, r.seq);
  }
  const latest = sorted.at(-1);
  await tx`
    insert into public.device_status (device_id, household_id, boot_id, uptime_s, rssi_dbm, local_warning, warming_up,
      mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold, mq6_valid, mq2_valid, dht22_valid,
      relay_state, valve_reported, valve_mode, last_sequence, sample_interval_ms, updated_at)
    values (${device.id}, ${device.householdId}, ${t.boot_id}, ${Math.floor(t.uptime_ms / 1000)}, ${t.rssi_dbm ?? null},
      ${t.local_warning}, ${t.warming_up}, ${t.baselines.mq6}, ${t.baselines.mq2}, ${t.thresholds.mq6}, ${t.thresholds.mq2},
      ${latest?.mq6_valid ?? null}, ${latest?.mq2_valid ?? null}, ${latest?.dht_valid ?? null},
      ${latest?.relay ?? null}, ${t.valve.reported}, ${t.valve.mode}, ${lastSeq}, ${t.sample_interval_ms}, now())
    on conflict (device_id) do update set household_id = excluded.household_id, boot_id = excluded.boot_id,
      uptime_s = excluded.uptime_s, rssi_dbm = excluded.rssi_dbm, local_warning = excluded.local_warning,
      warming_up = excluded.warming_up, mq6_baseline = excluded.mq6_baseline, mq2_baseline = excluded.mq2_baseline,
      mq6_threshold = excluded.mq6_threshold, mq2_threshold = excluded.mq2_threshold,
      mq6_valid = coalesce(excluded.mq6_valid, device_status.mq6_valid), mq2_valid = coalesce(excluded.mq2_valid, device_status.mq2_valid),
      dht22_valid = coalesce(excluded.dht22_valid, device_status.dht22_valid), relay_state = excluded.relay_state,
      valve_reported = excluded.valve_reported, valve_mode = excluded.valve_mode,
      last_sequence = coalesce(excluded.last_sequence, device_status.last_sequence), sample_interval_ms = excluded.sample_interval_ms,
      updated_at = now()`;
  const opened = await reconcileState(tx, device, {
    warning: t.local_warning, softwareSimulation: t.software_simulation, sources: t.warning_sources,
    sensorsOk: latest ? latest.mq6_valid && latest.mq2_valid : null, dhtOk: latest ? latest.dht_valid : null,
  });
  return { inserted, duplicates, gaps, quarantined, opened, latest };
}

/** Aligns alerts with the state the device reports. Shared by telemetry and the event path. */
export type OpenedAlert = { id: string; type: string; software?: boolean; experimental?: boolean };

/** `sources`: which firmware rules drive the local alarm (relative / experimental / simulation). One
 *  POSSIBLE_LEAK alert per ongoing incident (the open-alert uniqueness rule); later sources are merged
 *  into its details. A real reading never stays filed under a device test: an active software-simulation
 *  alert is closed and a genuine one opened. Software-simulation alerts are not pushed to the household. */
export async function reconcileState(tx: Tx, device: DeviceCtx,
  s: { warning: boolean | null; softwareSimulation: boolean; sensorsOk: boolean | null; dhtOk: boolean | null; sources?: string[] }) {
  const d = { deviceId: device.id, householdId: device.householdId, isSimulation: device.kind === "virtual" };
  const opened: OpenedAlert[] = [];
  await resolveAlert(tx, device.id, "DEVICE_OFFLINE");
  if (s.warning === true) {
    const detection = (s.sources ?? []).filter((x) => x !== "simulation");
    if (!s.softwareSimulation) {
      await tx`update public.alert_events set status = 'resolved', resolved_at = now()
        where device_id = ${device.id} and type = 'POSSIBLE_LEAK' and status = 'active'
          and coalesce((details ->> 'software_simulation')::boolean, false)`;
    }
    const id = await openAlert(tx, d, "POSSIBLE_LEAK", { software_simulation: s.softwareSimulation, source: "device",
      ...(s.sources ? { detection } : {}) });
    if (id) opened.push({ id, type: "POSSIBLE_LEAK", software: s.softwareSimulation, experimental: isExperimentalOnly({ detection }) });
    else if (detection.length) {
      await tx`update public.alert_events set details = details || jsonb_build_object('detection',
          (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text(coalesce(details -> 'detection', '[]'::jsonb) || ${tx.json(detection)}) x))
        where device_id = ${device.id} and type = 'POSSIBLE_LEAK' and status = 'active'`;
    }
  } else if (s.warning === false) await resolveAlert(tx, device.id, "POSSIBLE_LEAK");
  if (s.sensorsOk === false) { const id = await openAlert(tx, d, "SENSOR_FAULT"); if (id) opened.push({ id, type: "SENSOR_FAULT" }); }
  else if (s.sensorsOk === true) await resolveAlert(tx, device.id, "SENSOR_FAULT");
  if (s.dhtOk === false) await openAlert(tx, d, "DHT_FAILURE");
  else if (s.dhtOk === true) await resolveAlert(tx, device.id, "DHT_FAILURE");
  return opened;
}

/** Opens DEVICE_OFFLINE alerts for silent physical devices. Called lazily on reads and by
 *  the optional free scheduled job (/api/cron/offline-check). */
export async function sweepOffline() {
  if (databaseTenancy()) {
    const { sweepOfflineTenants } = await import("../tenancy/devices");
    return sweepOfflineTenants();
  }
  const opened = await asService(async (tx) => {
    const rows = await tx`
      select d.id, d.household_id, d.kind, d.state, d.serial from public.devices d
      left join public.device_status s on s.device_id = d.id
      where d.kind = 'physical' and d.state = 'active' and d.household_id is not null
        and ((d.last_seen_at is null and coalesce(d.paired_at, now()) < now() - interval '10 minutes') or d.last_seen_at < now() - greatest(interval '90 seconds', make_interval(secs => coalesce(s.sample_interval_ms, 2500) * 12 / 1000.0)))`;
    const out: { id: string; householdId: string }[] = [];
    for (const r of rows) {
      const id = await openAlert(tx, { deviceId: r.id, householdId: r.household_id, isSimulation: false }, "DEVICE_OFFLINE");
      if (id) out.push({ id, householdId: r.household_id });
    }
    return out;
  });
  for (const a of opened) await notifyAlert({ householdId: a.householdId, alertId: a.id, type: "DEVICE_OFFLINE", isSimulation: false });
  return opened.length;
}
