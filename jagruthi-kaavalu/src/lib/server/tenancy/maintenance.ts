/* Tenant-aware maintenance (Phase 4.5): hourly rollups per household database, platform aggregate
 * synchronisation, and the background follow-up of device assignment changes. Runs in the maintenance
 * worker process (`npm run tenancy -- worker`) as the control-plane login jk_worker (group jk_maintenance)
 * and each household's maintenance login (group jk_tenant_maint): never as the web application, never
 * as a superuser, and never with a household's runtime credentials.
 *
 * Fairness and recovery: tenants are visited in next_attempt_at order with bounded concurrency; each
 * tenant gets a time budget per pass; a failing tenant backs off exponentially (tenant_maintenance) and
 * cannot block or starve the others. Every step is idempotent (rollups recompute marked hours from raw;
 * snapshots replace by key under a version check), so an interrupted pass is simply run again. */
import type postgres from "postgres";
import { TenantPoolManager } from "./pools";
import { tenantUrl } from "./config";
import { aadFor, decryptSecret } from "./secrets";
import { assertTenantNames } from "./naming";
import { claimJobs, completeJob, failJob, type Job } from "./jobs";
import { errorCode } from "./provision";
import { expectedTenantVersion } from "./tenant-migrations";

export type MaintCtx = {
  /** jk_worker login connected to the control plane */
  control: postgres.Sql;
  server: { host: string; port: number; ssl: boolean };
  pools: TenantPoolManager;
  env?: NodeJS.ProcessEnv;
  log?: (s: string) => void;
  owner?: string;
};

type MRoute = { householdId: string; database: string; login: string; credVersion: number; ct: { keyId: string; iv: Buffer; ciphertext: Buffer; tag: Buffer }; status: string };

const asMaint = <T>(ctx: MaintCtx, fn: (tx: postgres.TransactionSql) => Promise<T>) =>
  ctx.control.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return fn(tx); }) as Promise<T>;

async function maintRoute(ctx: MaintCtx, hid: string): Promise<MRoute> {
  const [r] = await asMaint(ctx, (tx) => tx`select t.household_id::text, t.database_name, t.owner_role, t.runtime_login, t.maintenance_login, t.status, t.schema_version,
      c.login, c.version, c.key_id, c.iv, c.ciphertext, c.tag
    from public.tenant_databases t
    left join public.tenant_credentials c on c.household_id = t.household_id and c.purpose = 'maintenance' and c.retired_at is null
   where t.household_id = ${hid}`);
  if (!r) throw new Error("TENANT_NOT_FOUND");
  assertTenantNames({ database: r.database_name, owner: r.owner_role, runtime: r.runtime_login, maintenance: r.maintenance_login });
  if (!["ready", "archived"].includes(r.status)) throw new Error("TENANT_NOT_READY");
  if (r.schema_version !== expectedTenantVersion()) throw new Error("TENANT_UPGRADE_REQUIRED");
  if (!r.login || r.login !== r.maintenance_login) throw new Error("TENANT_CREDENTIALS_MISSING");
  return { householdId: r.household_id, database: r.database_name, login: r.login, credVersion: r.version, status: r.status,
           ct: { keyId: r.key_id, iv: r.iv, ciphertext: r.ciphertext, tag: r.tag } };
}

/** A transaction on a household database as its maintenance login (group jk_tenant_maint). */
export async function maintTx<T>(ctx: MaintCtx, hid: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const route = await maintRoute(ctx, hid);
  return ctx.pools.with({
    database: route.database, credVersion: route.credVersion,
    url: () => tenantUrl(ctx.server, route.database, route.login, decryptSecret(route.ct, aadFor(hid, "maintenance", route.credVersion), ctx.env)),
  }, (sql) => sql.begin(async (tx) => {
    await tx.unsafe("set local role jk_tenant_maint");
    const [id] = await tx`select household_id::text as h from jk_tenant.identity`;
    if (id?.h !== hid) { ctx.pools.invalidate(route.database); throw new Error("TENANT_IDENTITY_MISMATCH"); }
    return fn(tx);
  }) as Promise<T>);
}

// ---------------------------------------------------------------- hourly rollups
export type RollupOutcome = { processed: number; upserted: number; emptied: number; skippedPurged: number; batches: number; windowMarks: number; complete: boolean };

/** Processes the household's dirty hours in bounded batches within a time budget. */
export async function rollupTenant(ctx: MaintCtx, hid: string, opts: { batch?: number; maxBatches?: number; budgetMs?: number } = {}): Promise<RollupOutcome> {
  const batch = opts.batch ?? 200, maxBatches = opts.maxBatches ?? 50, budget = opts.budgetMs ?? 10_000;
  const started = Date.now();
  const out: RollupOutcome = { processed: 0, upserted: 0, emptied: 0, skippedPurged: 0, batches: 0, windowMarks: 0, complete: false };
  const runId = await maintTx(ctx, hid, async (tx) => {
    out.windowMarks = (await tx`select public.rollup_mark_window_changes(1000) as n`)[0]!.n as number;
    return (await tx`insert into public.maintenance_runs (task) values ('rollup') returning id`)[0]!.id as bigint;
  });
  try {
    while (out.batches < maxBatches && Date.now() - started < budget) {
      const [r] = await maintTx(ctx, hid, (tx) => tx`select * from public.rollup_process_batch(${batch})`);
      out.batches++;
      out.processed += r!.processed as number; out.upserted += r!.upserted as number; out.emptied += r!.emptied as number; out.skippedPurged += r!.skipped_purged as number;
      if ((r!.processed as number) < batch) { out.complete = true; break; }
    }
    await maintTx(ctx, hid, (tx) => tx`update public.maintenance_runs set finished_at = now(), status = 'ok', items = ${out.processed},
      details = ${tx.json(out as never)} where id = ${runId}`);
  } catch (e) {
    await maintTx(ctx, hid, (tx) => tx`update public.maintenance_runs set finished_at = now(), status = 'failed', error = ${errorCode(e)} where id = ${runId}`).catch(() => {});
    throw e;
  }
  return out;
}

/** Enqueues one bounded window of pre-existing history for summarisation (resumable). */
export async function backfillTenant(ctx: MaintCtx, hid: string, opts: { windowHours?: number; dryRun?: boolean } = {}) {
  const [r] = await maintTx(ctx, hid, (tx) => tx`select * from public.rollup_backfill_enqueue(make_interval(hours => ${opts.windowHours ?? 24}), ${!!opts.dryRun})`);
  return { windowFrom: r!.window_from as Date | null, windowTo: r!.window_to as Date | null, hours: r!.hours as number, done: r!.done as boolean };
}

/** Retention for one household database: dry run by default; execution is explicit and bounded. */
export async function retentionTenant(ctx: MaintCtx, hid: string, opts: { days?: number; batch?: number; execute?: boolean } = {}) {
  return maintTx(ctx, hid, async (tx) => {
    const [r] = await tx`select * from public.purge_raw_telemetry(${opts.days ?? 30}, ${opts.batch ?? 50000}, ${!opts.execute})`;
    await tx`insert into public.maintenance_runs (task, finished_at, status, items, details)
      values ('retention', now(), ${opts.execute ? "ok" : "dry_run"}, ${Number(r!.deleted)}, ${tx.json({ eligible: Number(r!.eligible), blocked: Number(r!.blocked_unsummarised), days: opts.days ?? 30 })})`;
    return { eligible: Number(r!.eligible), deleted: Number(r!.deleted), blockedUnsummarised: Number(r!.blocked_unsummarised), cutoff: r!.cutoff as Date, executed: !!opts.execute };
  });
}

// ---------------------------------------------------------------- platform synchronisation
type Snapshot = {
  version: number | string; householdId: string; schemaVersion: number; generatedAt: string; since: string;
  devices: unknown[]; hours: [string, string, number, number, number, number, number, boolean, number, number, unknown, number][];
  incidents: { day: string; provenance: string; severity: string; type: string; active: number; n: number }[];
  activeIncidents: { provenance: string; n: number }[];
  ackDelays: { day: string; delays: number[] | null; n: number }[];
  notifications: { day: string; channel: string; status: string; reason: string | null; provenance: string | null; n: number }[];
  rollup: unknown; storage: unknown;
};

export type SyncOutcome = { applied: boolean; version: string; hours: number; incidents: number; reason?: "stale" };

/** Pulls the household's aggregate snapshot and replaces its platform projection rows, only if the
 *  snapshot is newer than the stored one (duplicates and out-of-order deliveries are ignored). */
export async function syncTenant(ctx: MaintCtx, hid: string, opts: { sinceDays?: number } = {}): Promise<SyncOutcome> {
  const since = new Date(Date.now() - (opts.sinceDays ?? 32) * 86_400_000);
  const snap = await maintTx(ctx, hid, async (tx) => (await tx`select jk_tenant.platform_snapshot(${since}) as s`)[0]!.s as Snapshot);
  return applySnapshot(ctx, hid, snap, (await maintRoute(ctx, hid)).database);
}

export async function applySnapshot(ctx: MaintCtx, hid: string, s: Snapshot, sourceDb: string): Promise<SyncOutcome> {
  if (s.householdId !== hid) throw new Error("TENANT_IDENTITY_MISMATCH");
  const version = BigInt(s.version).toString();
  return asMaint(ctx, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${"jk-sync:" + hid}))`;
    const [cur] = await tx`select version::text from public.platform_tenant_snapshots where household_id = ${hid}`;
    if (cur && BigInt(cur.version as string) >= BigInt(version)) return { applied: false, version, hours: 0, incidents: 0, reason: "stale" as const };
    const summary = { devices: s.devices, activeIncidents: s.activeIncidents, rollup: s.rollup, storage: s.storage };
    await tx`insert into public.platform_tenant_snapshots (household_id, version, source_database, schema_version, generated_at, synced_at, window_from, summary)
      values (${hid}, ${version}, ${sourceDb}, ${s.schemaVersion}, ${s.generatedAt}, now(), ${s.since}, ${tx.json(summary as never)})
      on conflict (household_id) do update set version = excluded.version, source_database = excluded.source_database, schema_version = excluded.schema_version,
        generated_at = excluded.generated_at, synced_at = now(), window_from = excluded.window_from, summary = excluded.summary`;
    // replace the window (hours from `since`, days from since's IST date)
    await tx`delete from public.platform_tenant_hours where household_id = ${hid} and hour_start >= ${s.since}`;
    for (let i = 0; i < s.hours.length; i += 1000) {
      const chunk = s.hours.slice(i, i + 1000).map((x) => ({ household_id: hid, device_id: x[0], hour_start: x[1], readings: x[2], valid_gas: x[3],
        device_test: x[4], first_t: x[5], last_t: x[6], last_ok: x[7], connected_s: x[8], monitored_s: x[9], gaps: tx.json((x[10] ?? []) as never),
        evidence_window_s: x[11], version }));
      await tx`insert into public.platform_tenant_hours ${tx(chunk as never)}`;
    }
    const sinceDay = tx`(${s.since}::timestamptz at time zone 'Asia/Kolkata')::date`;
    await tx`delete from public.platform_tenant_incidents where household_id = ${hid} and day_ist >= ${sinceDay}`;
    for (const r of s.incidents) {
      await tx`insert into public.platform_tenant_incidents (household_id, day_ist, provenance, severity, type, active, incidents, version)
        values (${hid}, ${r.day}, ${r.provenance}, ${r.severity}, ${r.type}, ${r.active}, ${r.n}, ${version})`;
    }
    await tx`delete from public.platform_tenant_ack_delays where household_id = ${hid} and day_ist >= ${sinceDay}`;
    for (const r of s.ackDelays) {
      await tx`insert into public.platform_tenant_ack_delays (household_id, day_ist, incidents, delays_s, version)
        values (${hid}, ${r.day}, ${r.n}, ${(r.delays ?? []).map(Number)}::numeric[], ${version})`;
    }
    await tx`delete from public.platform_tenant_notifications where household_id = ${hid} and day_ist >= ${sinceDay}`;
    for (const r of s.notifications) {
      await tx`insert into public.platform_tenant_notifications (household_id, day_ist, channel, status, reason, provenance, n, version)
        values (${hid}, ${r.day}, ${r.channel}, ${r.status}, ${r.reason ?? ""}, ${r.provenance ?? ""}, ${r.n}, ${version})
        on conflict (household_id, day_ist, channel, status, reason, provenance) do update set n = excluded.n, version = excluded.version`;
    }
    return { applied: true, version, hours: s.hours.length, incidents: s.incidents.length };
  });
}

// ---------------------------------------------------------------- device follow-ups (outbox jobs)
export async function deviceFollowUp(ctx: MaintCtx, job: Job) {
  const hid = job.household_id!;
  const deviceId = String(job.payload.deviceId ?? "");
  const generation = Number(job.payload.generation ?? 0);
  if (!/^[0-9a-f-]{36}$/.test(deviceId) || !Number.isInteger(generation) || generation < 1) throw new Error("VALIDATION_FAILED");
  const releasedAt = typeof job.payload.releasedAt === "string" ? job.payload.releasedAt : null;
  if (job.kind === "device_release") {
    return maintTx(ctx, hid, async (tx) => ({ expired: (await tx`select jk_tenant.release_device(${deviceId}::uuid, ${generation}::bigint, 'device_unpaired', ${releasedAt}::timestamptz) as n`)[0]!.n as number }));
  }
  // attach only if the control plane still says this device belongs to this household at this generation
  const [d] = await asMaint(ctx, (tx) => tx`select id::text, serial, household_id::text, kind::text, state::text, name, firmware_version, valve_hardware_validated, paired_at, assignment_generation
    from public.devices where id = ${deviceId}`);
  if (!d || d.household_id !== hid || d.state !== "active" || Number(d.assignment_generation) !== generation) return { skipped: "superseded" };
  await maintTx(ctx, hid, (tx) => tx`select jk_tenant.attach_device(${deviceId}::uuid, ${d.serial}, ${d.kind}::public.device_kind, ${d.name}, ${d.firmware_version},
    ${d.valve_hardware_validated}, ${d.paired_at}, ${generation}::bigint)`);
  return { attached: true };
}

export async function runDeviceJobs(ctx: MaintCtx, limit = 10) {
  const owner = ctx.owner ?? `maint-${process.pid}`;
  const jobs = await claimJobs(ctx.control, "jk_maintenance", ["device_attach", "device_release"], owner, limit);
  let ok = 0, failed = 0;
  for (const j of jobs) {
    try { await deviceFollowUp(ctx, j); await completeJob(ctx.control, "jk_maintenance", j.id, owner); ok++; }
    catch (e) { await failJob(ctx.control, "jk_maintenance", j.id, owner, errorCode(e)); failed++; ctx.log?.(`job ${j.id} (${j.kind}) failed: ${errorCode(e)}`); }
  }
  return { claimed: jobs.length, ok, failed };
}

// ---------------------------------------------------------------- one maintenance pass over tenants
export async function maintenancePass(ctx: MaintCtx, opts: { limit?: number; concurrency?: number; rollup?: boolean; sync?: boolean; only?: string[] } = {}) {
  const limit = opts.limit ?? 25, conc = Math.max(1, Math.min(opts.concurrency ?? 2, 8));
  const due = await asMaint(ctx, (tx) => tx`select t.household_id::text as hid from public.tenant_databases t
      left join public.tenant_maintenance m on m.household_id = t.household_id
     where t.status in ('ready', 'archived') and coalesce(m.next_attempt_at, '-infinity') <= now()
       and (${opts.only ?? null}::uuid[] is null or t.household_id = any(${opts.only ?? null}::uuid[]))
     order by coalesce(m.next_attempt_at, '-infinity'), t.household_id limit ${limit}`);
  const results: { hid: string; ok: boolean; code?: string; rollup?: RollupOutcome; sync?: SyncOutcome }[] = [];
  const queue = due.map((r) => r.hid as string);
  const workers = Array.from({ length: Math.min(conc, queue.length) }, async () => {
    for (let hid = queue.shift(); hid; hid = queue.shift()) {
      const r: (typeof results)[number] = { hid, ok: true };
      try {
        if (opts.rollup !== false) r.rollup = await rollupTenant(ctx, hid);
        if (opts.sync !== false) r.sync = await syncTenant(ctx, hid);
      } catch (e) { r.ok = false; r.code = errorCode(e); }
      await asMaint(ctx, (tx) => tx`insert into public.tenant_maintenance as m (household_id, last_rollup_at, last_rollup_status, last_rollup_items, last_sync_at, last_sync_status,
          last_sync_version, consecutive_failures, next_attempt_at, last_error_code, updated_at)
        values (${hid}, ${r.rollup ? new Date() : null}, ${r.rollup ? (r.rollup.complete ? "ok" : "partial") : r.ok ? null : "failed"}, ${r.rollup?.processed ?? null},
          ${r.sync ? new Date() : null}, ${r.sync ? (r.sync.applied ? "ok" : "stale_ignored") : null}, ${r.sync?.applied ? r.sync.version : null},
          ${r.ok ? 0 : 1}, now() + make_interval(secs => ${r.ok ? 0 : 30}), ${r.code ?? null}, now())
        on conflict (household_id) do update set
          last_rollup_at = coalesce(excluded.last_rollup_at, m.last_rollup_at), last_rollup_status = coalesce(excluded.last_rollup_status, m.last_rollup_status),
          last_rollup_items = coalesce(excluded.last_rollup_items, m.last_rollup_items),
          last_sync_at = coalesce(excluded.last_sync_at, m.last_sync_at), last_sync_status = coalesce(excluded.last_sync_status, m.last_sync_status),
          last_sync_version = coalesce(excluded.last_sync_version, m.last_sync_version),
          consecutive_failures = case when ${r.ok} then 0 else m.consecutive_failures + 1 end,
          next_attempt_at = case when ${r.ok} then now() else now() + make_interval(secs => least(3600, 30 * power(2, m.consecutive_failures))) end,
          last_error_code = case when ${r.ok} then null else excluded.last_error_code end, updated_at = now()`).catch(() => {});
      results.push(r);
    }
  });
  await Promise.all(workers);
  return results;
}
