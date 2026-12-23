import "server-only";
/* Device traffic in database tenancy mode (Phase 4.5).
 *
 * Routing: the device authenticates against the CONTROL PLANE (device registry and credential hash). Its
 * household and assignment generation are read from the registry at that moment, never from the request.
 * The upload is then written to that household's own database, in one transaction, and the HTTP response
 * (the device's acknowledgement, which lets it drop its local buffer) is only produced after that commit.
 *
 * Reassignment safety (assignment generations):
 *   * the household database keeps a history row per device with the generation it was attached at;
 *     ingestion attaches the device first if the background attach job has not run yet (idempotent);
 *   * a database whose history row is NEWER than the registry's generation refuses the upload (409,
 *     DEVICE_REASSIGNED: the registry read was stale; the device retries and is routed afresh);
 *   * a released history row at the same generation (the device was unpaired from this household) moves the
 *     upload to telemetry_quarantine ('generation_mismatch') instead of the readings table;
 *   * readings sampled before the assignment began are quarantined ('before_assignment');
 *   * readings racing a release (sampled after the control plane released the device) are moved to
 *     quarantine when the release job runs ('after_release').
 *   Quarantined readings are kept for inspection and never used by alerts, analytics or rollups.
 *
 * Contact projection: the control plane keeps devices.last_seen_at / firmware_version and a few non-
 * sensitive health facts of device_status (sample interval, sensor validity) for platform connectivity and
 * offline detection. It is updated after the tenant commit and throttled (at most every 10 s per device
 * unless something changed); it never holds readings. */
import { asService, type Tx } from "../db";
import { AppError } from "../errors";
import { householdServiceTx } from "./household";
import type { Telemetry } from "@/lib/schemas/device";
import type { DeviceCtx } from "../services/devices";

type Facts = { serial: string; kind: "physical" | "virtual"; name: string; firmware_version: string | null; valve_hardware_validated: boolean;
  paired_at: Date | null; household_id: string | null; state: string; assignment_generation: number };

async function controlFacts(deviceId: string): Promise<Facts | null> {
  const [d] = await asService((tx) => tx`select serial, kind::text, name, firmware_version, valve_hardware_validated, paired_at, household_id::text,
      state::text, assignment_generation::int from public.devices where id = ${deviceId}`);
  return (d as unknown as Facts) ?? null;
}

export type Attachment = { state: "active" | "released"; generation: number; pairedAt: Date | null };

/** Ensures the household database's history row for this device is at the registry's generation.
 *  Must run inside a household-database transaction (service role). Locks the history row. */
export async function ensureAttached(tx: Tx, deviceId: string, f: Facts): Promise<Attachment> {
  const read = async () => (await tx`select state::text, assignment_generation::int as g, paired_at from public.devices where id = ${deviceId} for update`)[0];
  let row = await read();
  if (!row || (row.g as number) < f.assignment_generation) {
    await tx`select jk_tenant.attach_device(${deviceId}::uuid, ${f.serial}, ${f.kind}::public.device_kind, ${f.name}, ${f.firmware_version},
      ${f.valve_hardware_validated}, ${f.paired_at}, ${f.assignment_generation}::bigint)`;
    row = await read();
  }
  if (!row) throw new AppError("TENANT_UNAVAILABLE", 503);
  if ((row.g as number) > f.assignment_generation) throw new AppError("DEVICE_REASSIGNED", 409);
  return { state: row.state === "active" ? "active" : "released", generation: row.g as number, pairedAt: (row.paired_at as Date | null) ?? f.paired_at };
}

/** Throttled projection of contact and health facts to the control plane (after the tenant commit). */
export async function projectContact(deviceId: string, generation: number, firmware: string | null,
  health?: { sampleIntervalMs: number | null; mq6: boolean | null; mq2: boolean | null; dht: boolean | null }) {
  await asService(async (tx) => {
    await tx`update public.devices set last_seen_at = now(), firmware_version = coalesce(${firmware}, firmware_version)
      where id = ${deviceId} and assignment_generation = ${generation}
        and (last_seen_at is null or last_seen_at < now() - interval '10 seconds' or firmware_version is distinct from coalesce(${firmware}, firmware_version))`;
    if (health) {
      await tx`insert into public.device_status (device_id, household_id, sample_interval_ms, mq6_valid, mq2_valid, dht22_valid, updated_at)
        select d.id, d.household_id, ${health.sampleIntervalMs}, ${health.mq6}, ${health.mq2}, ${health.dht}, now()
          from public.devices d where d.id = ${deviceId} and d.assignment_generation = ${generation}
        on conflict (device_id) do update set household_id = excluded.household_id, sample_interval_ms = coalesce(excluded.sample_interval_ms, device_status.sample_interval_ms),
          mq6_valid = coalesce(excluded.mq6_valid, device_status.mq6_valid), mq2_valid = coalesce(excluded.mq2_valid, device_status.mq2_valid),
          dht22_valid = coalesce(excluded.dht22_valid, device_status.dht22_valid), updated_at = now()
        where device_status.updated_at < now() - interval '10 seconds'
           or device_status.sample_interval_ms is distinct from coalesce(excluded.sample_interval_ms, device_status.sample_interval_ms)
           or device_status.mq6_valid is distinct from coalesce(excluded.mq6_valid, device_status.mq6_valid)
           or device_status.mq2_valid is distinct from coalesce(excluded.mq2_valid, device_status.mq2_valid)
           or device_status.dht22_valid is distinct from coalesce(excluded.dht22_valid, device_status.dht22_valid)`;
    }
  });
}

export async function ingestTelemetryTenant(device: DeviceCtx, t: Telemetry) {
  const { ingestInto } = await import("../services/devices");
  const { notifyAlert } = await import("../services/notifications");
  const receivedAt = Date.now();
  const f = await controlFacts(device.id);
  if (!f || f.state === "revoked") throw new AppError("DEVICE_UNAUTHORIZED", 401);
  if (!f.household_id || f.state !== "active") {
    // Not assigned to any household: there is no household database to hold the readings, so they are
    // DISCARDED (not stored anywhere). Documented difference from shared mode, which stores them with
    // household_id null. Contact is still recorded in the registry.
    await projectContact(device.id, f.assignment_generation, t.firmware_version);
    return { inserted: 0, duplicates: 0, gaps: 0, quarantined: 0, discarded: t.readings.length, unassigned: true };
  }
  const hid = f.household_id;
  const ctx: DeviceCtx = { ...device, householdId: hid };
  const r = await householdServiceTx(hid, async (tx) => {
    const a = await ensureAttached(tx, device.id, f);
    if (a.state !== "active") {
      let q = 0;
      for (const x of t.readings) {
        const res = await tx`insert into public.telemetry_quarantine (device_id, boot_id, sequence_number, sampled_at, reason, assignment_generation)
          values (${device.id}, ${t.boot_id}, ${x.seq}, ${new Date(receivedAt - (t.uptime_ms - x.uptime_ms))}, 'generation_mismatch', ${f.assignment_generation})
          on conflict (device_id, boot_id, sequence_number) do nothing`;
        q += res.count;
      }
      return { inserted: 0, duplicates: t.readings.length - q, gaps: 0, quarantined: q, opened: [] as { id: string; type: string; software?: boolean; experimental?: boolean }[], latest: undefined };
    }
    const out = await ingestInto(tx, ctx, t, receivedAt, { generation: f.assignment_generation, pairedAt: a.pairedAt });
    await tx`update public.devices set last_seen_at = now(), firmware_version = ${t.firmware_version} where id = ${device.id}`;
    return out;
  }, { sub: device.id });
  // committed in the household database: now the (throttled) control-plane projection and notifications
  await projectContact(device.id, f.assignment_generation, t.firmware_version, {
    sampleIntervalMs: t.sample_interval_ms, mq6: r.latest?.mq6_valid ?? null, mq2: r.latest?.mq2_valid ?? null, dht: r.latest?.dht_valid ?? null,
  }).catch(() => {});   // a projection failure must not turn a committed upload into a retry
  for (const a of r.opened) await notifyAlert({ householdId: hid, alertId: a.id, type: a.type, isSimulation: !!a.software, experimental: !!a.experimental });
  return { inserted: r.inserted, duplicates: r.duplicates, gaps: r.gaps, quarantined: r.quarantined };
}

/** Immediate device events (warning raised/cleared, faults, local isolation) in database mode. */
export async function deviceEventTenant(device: DeviceCtx, e: { event: string; boot_id: string; software_simulation: boolean; detail?: Record<string, unknown> | null }) {
  const { reconcileState } = await import("../services/devices");
  const { notifyAlert } = await import("../services/notifications");
  const f = await controlFacts(device.id);
  if (!f || f.state === "revoked") throw new AppError("DEVICE_UNAUTHORIZED", 401);
  const details = { boot_id: e.boot_id, software_simulation: e.software_simulation, ...(e.detail ?? {}) };
  if (!f.household_id || f.state !== "active") {
    await asService((tx) => tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
      values (${device.id}, 'device', null, ${"device." + e.event}, 'device', ${device.id}, ${tx.json(details as never)})`);
    await projectContact(device.id, f.assignment_generation, null);
    return { ok: true };
  }
  const hid = f.household_id;
  const opened = await householdServiceTx(hid, async (tx) => {
    const a = await ensureAttached(tx, device.id, f);
    await tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
      values (${device.id}, 'device', ${hid}, ${"device." + e.event}, 'device', ${device.id}, ${tx.json(details as never)})`;
    if (a.state !== "active") return [] as { id: string; type: string; software?: boolean; experimental?: boolean }[];
    await tx`update public.devices set last_seen_at = now() where id = ${device.id}`;
    const s = { warning: null as boolean | null, softwareSimulation: e.software_simulation, sensorsOk: null as boolean | null, dhtOk: null as boolean | null };
    if (e.event === "warning_raised") s.warning = true;
    if (e.event === "warning_cleared") s.warning = false;
    if (e.event === "sensor_fault") s.sensorsOk = false;
    if (e.event === "sensor_ok") s.sensorsOk = true;
    if (e.event === "dht_failure") s.dhtOk = false;
    if (e.event === "dht_ok") s.dhtOk = true;
    if (e.event === "local_isolation" || e.event === "manual_shutoff")
      await tx`update public.device_status set valve_reported = 'closed', updated_at = now() where device_id = ${device.id}`;
    if (e.event === "manual_restore")
      await tx`update public.device_status set valve_reported = 'open', updated_at = now() where device_id = ${device.id}`;
    return reconcileState(tx, { ...device, householdId: hid }, s);
  }, { sub: device.id });
  await projectContact(device.id, f.assignment_generation, null).catch(() => {});
  for (const a of opened) await notifyAlert({ householdId: hid, alertId: a.id, type: a.type, isSimulation: !!a.software, experimental: !!a.experimental });
  return { ok: true };
}

/** Device command poll / acknowledgement in database mode: commands live in the household database of
 *  the device's CURRENT assignment, so a command of a previous household can never be delivered. */
export async function deviceCommandTx<T>(device: DeviceCtx, fn: (tx: Tx) => Promise<T>, empty: T): Promise<T> {
  const f = await controlFacts(device.id);
  if (!f || f.state === "revoked") throw new AppError("DEVICE_UNAUTHORIZED", 401);
  if (!f.household_id || f.state !== "active") { await projectContact(device.id, f.assignment_generation, null); return empty; }
  const out = await householdServiceTx(f.household_id, async (tx) => {
    const a = await ensureAttached(tx, device.id, f);
    if (a.state !== "active") return empty;
    await tx`update public.devices set last_seen_at = now() where id = ${device.id}`;
    return fn(tx);
  }, { sub: device.id });
  await projectContact(device.id, f.assignment_generation, null).catch(() => {});
  return out;
}

/** DEVICE_OFFLINE sweep in database mode: candidates from the control plane's projected contact times,
 *  alerts opened in each household's own database (one failing household does not stop the others). */
export async function sweepOfflineTenants() {
  const { openAlert } = await import("../services/alerts");
  const { notifyAlert } = await import("../services/notifications");
  const rows = await asService((tx) => tx`
    select d.id::text, d.household_id::text from public.devices d
      join public.tenant_databases t on t.household_id = d.household_id and t.status = 'ready'
      left join public.device_status s on s.device_id = d.id
     where d.kind = 'physical' and d.state = 'active' and d.household_id is not null
       and ((d.last_seen_at is null and coalesce(d.paired_at, now()) < now() - interval '10 minutes') or d.last_seen_at < now() - greatest(interval '90 seconds', make_interval(secs => coalesce(s.sample_interval_ms, 2500) * 12 / 1000.0)))`);
  let opened = 0;
  for (const r of rows) {
    try {
      const id = await householdServiceTx(r.household_id as string, async (tx) => {
        const [h] = await tx`select state::text from public.devices where id = ${r.id}`;
        if (h?.state !== "active") return null;
        return openAlert(tx, { deviceId: r.id as string, householdId: r.household_id as string, isSimulation: false }, "DEVICE_OFFLINE");
      });
      if (id) { opened++; await notifyAlert({ householdId: r.household_id as string, alertId: id, type: "DEVICE_OFFLINE", isSimulation: false }); }
    } catch { /* that household is unavailable: reported by health checks, others continue */ }
  }
  return opened;
}
