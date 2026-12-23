/* Phase 4.5: durable jobs, provisioning recovery, the tenant-aware maintenance worker (hourly rollups,
 * Phase 4 equivalence), platform aggregate synchronisation (versioned, no double counting) and fairness
 * (a failing household does not block the others). Real databases; maintenance runs as the restricted
 * worker login jk_worker_t45 + each household's maintenance login. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { TEST_URL, harness, applyHarnessEnv } from "./harness";
import { closeFixtures, cpAdmin, credentials, h, newHousehold, newUser, provisionCtx, tenantConn } from "./fixtures";
import { provisionTenant } from "../../src/lib/server/tenancy/provision";
import { claimJobs, completeJob, failJob } from "../../src/lib/server/tenancy/jobs";
import { TenantPoolManager } from "../../src/lib/server/tenancy/pools";
import type { MaintCtx } from "../../src/lib/server/tenancy/maintenance";

if (harness) applyHarnessEnv(harness);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));
const d = TEST_URL && harness ? describe : describe.skip;

let worker: postgres.Sql;
let ctx: MaintCtx;
let mt: typeof import("../../src/lib/server/tenancy/maintenance");
let wk: typeof import("../../src/lib/server/tenancy/worker");

async function inTenant<T>(hid: string, db: string, q: (tx: postgres.TransactionSql) => Promise<T>, as: "service" | "maint" = "service") {
  const c = await credentials(hid);
  const cred = as === "maint" ? c.maintenance : c.runtime;
  const conn = tenantConn(db, cred.login, cred.password);
  try { return await conn.begin(async (tx) => { await tx.unsafe(`set local role jk_tenant_${as}`); return q(tx); }) as T; }
  finally { await conn.end(); }
}

/** A provisioned household with one physical device and `hours` hours of 2.5 s readings ending 2 h ago. */
async function withHistory(tag: string, hours = 2) {
  const x = await newHousehold(tag);
  const res = await provisionTenant(provisionCtx(), x.hid);
  const dev = crypto.randomUUID();
  await inTenant(x.hid, res.database, async (tx) => {
    await tx`select jk_tenant.attach_device(${dev}::uuid, ${"JK-MT" + tag.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8)}, 'physical', 'Kitchen', 'fw', false,
      now() - interval '1 day', 1)`;
    await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc,
        temperature_celsius, humidity_percent, sensor_uptime_s, assignment_generation)
      select ${x.hid}, ${dev}, 'b1', i, date_trunc('hour', now()) - make_interval(hours => ${hours} + 2) + make_interval(secs => i * 2.5),
             240 + (i % 7), 776, 27.0, 45.0, i, 1
        from generate_series(0, ${hours * 1440 - 1}) i
       where i not between 300 and 420`;   // a 5-minute gap in the first hour
  });
  return { ...x, db: res.database, dev };
}

d("tenancy maintenance worker, jobs and platform synchronisation", () => {
  beforeAll(async () => {
    worker = postgres(h.workerUrl, { max: 3, onnotice: () => {} });
    ctx = { control: worker, server: h.server, pools: new TenantPoolManager(), env: { ...process.env, TENANT_SECRET_KEYS: h.secretKeys }, owner: "test-worker" };
    mt = await import("../../src/lib/server/tenancy/maintenance");
    wk = await import("../../src/lib/server/tenancy/worker");
  });
  afterAll(async () => {
    await ctx?.pools.shutdown();
    await worker?.end({ timeout: 2 });
    const { db } = await import("@/lib/server/db");
    await db().end({ timeout: 2 });
    const { tenantPools } = await import("@/lib/server/tenancy/pools");
    await tenantPools().shutdown();
    await closeFixtures();
  });

  it("household creation registers the tenant and queues ONE provisioning job; the worker provisions it", async () => {
    const x = await newHousehold("job-prov");
    const reg = await cpAdmin()`select status, database_name, is_test from public.tenant_databases where household_id = ${x.hid}`;
    expect(reg).toHaveLength(1);
    expect(reg[0]!.status).toBe("pending");
    expect(reg[0]!.database_name).toMatch(/^jk_tt_[0-9a-f]{16}$/);
    const jobs = await cpAdmin()`select kind, status from public.tenant_jobs where household_id = ${x.hid}`;
    expect(jobs).toEqual([{ kind: "provision", status: "pending" }]);
    // the web runtime (jk_service) cannot claim provisioning jobs, and the maintenance worker cannot either
    await expect(claimJobs(worker, "jk_maintenance", ["provision"], "w", 5)).resolves.toEqual([]);
    let done = false;
    for (let i = 0; i < 20 && !done; i++) {   // other test households may be queued too; process until ours is done
      await wk.runProvisionJobs(provisionCtx(), "test-prov", 5);
      done = (await cpAdmin()`select status from public.tenant_databases where household_id = ${x.hid}`)[0]!.status === "ready";
    }
    expect(done).toBe(true);
    expect((await cpAdmin()`select status from public.tenant_jobs where household_id = ${x.hid}`)[0]!.status).toBe("succeeded");
  }, 120_000);

  it("provisioning is idempotent and recovers from an interrupted run", async () => {
    const x = await newHousehold("idem");
    const first = await provisionTenant(provisionCtx(), x.hid);
    expect(first.createdDatabase).toBe(true);
    // an interrupted run leaves an intermediate status: running again converges to ready without recreating
    await cpAdmin()`update public.tenant_databases set status = 'applying_schema' where household_id = ${x.hid}`;
    const again = await provisionTenant(provisionCtx(process.env.JK_TEST_VERBOSE ? console.log : undefined), x.hid);
    expect(again).toMatchObject({ status: "ready", createdDatabase: false, database: first.database });
    const [n] = await cpAdmin()`select count(*)::int n from pg_database where datname = ${first.database}`;
    expect(n!.n).toBe(1);
    // exactly one live credential per purpose after repeated runs
    const creds = await cpAdmin()`select purpose, count(*)::int n from public.tenant_credentials where household_id = ${x.hid} and retired_at is null group by 1 order by 1`;
    expect(creds).toEqual([{ purpose: "maintenance", n: 1 }, { purpose: "runtime", n: 1 }]);
  }, 120_000);

  it("concurrent provisioning of the same household never creates two databases", async () => {
    const x = await newHousehold("race");
    const ctxA = provisionCtx();
    const second = postgres(h.provisioner.url, { max: 2, onnotice: () => {} });
    try {
      const ctxB = { ...ctxA, control: second };
      const rs = await Promise.allSettled([provisionTenant(ctxA, x.hid), provisionTenant(ctxB, x.hid)]);
      const ok = rs.filter((r) => r.status === "fulfilled");
      const busy = rs.filter((r) => r.status === "rejected" && String((r.reason as Error).message) === "TENANT_PROVISIONING_BUSY");
      expect(ok.length + busy.length).toBe(2);
      expect(ok.length).toBeGreaterThanOrEqual(1);
      const [reg] = await cpAdmin()`select database_name, status from public.tenant_databases where household_id = ${x.hid}`;
      expect(reg!.status).toBe("ready");
      const [n] = await cpAdmin()`select count(*)::int n from pg_database where datname = ${reg!.database_name}`;
      expect(n!.n).toBe(1);
    } finally { await second.end(); }
  }, 120_000);

  it("job leases: an abandoned job is reclaimed after its lease expires and attempts are bounded", async () => {
    const x = await newHousehold("lease");
    await cpAdmin()`delete from public.tenant_jobs where household_id = ${x.hid}`;
    await cpAdmin()`insert into public.tenant_jobs (household_id, kind, idempotency_key, payload, max_attempts)
      values (${x.hid}, 'sync', ${"lease-test:" + x.hid}, '{}', 2)`;
    const take = () => claimJobs(worker, "jk_maintenance", ["sync"], "w-" + Math.random(), 50, 1);
    const mine = async () => (await take()).filter((j) => j.household_id === x.hid);
    const a = await mine();
    expect(a).toHaveLength(1);
    expect(await mine()).toHaveLength(0);                // leased: not claimable
    await new Promise((r) => setTimeout(r, 1300));       // the "crashed" worker's lease expires
    const b = await mine();
    expect(b).toHaveLength(1);
    expect(b[0]!.attempts).toBe(2);
    await completeJob(worker, "jk_maintenance", b[0]!.id, "someone-else");   // not the lease owner: no effect
    expect((await cpAdmin()`select status from public.tenant_jobs where id = ${b[0]!.id}`)[0]!.status).toBe("running");
    await new Promise((r) => setTimeout(r, 1300));
    expect(await mine()).toHaveLength(0);                // max_attempts reached: never claimed again
    // failure with retries left goes to retry_scheduled with back-off in the future
    await cpAdmin()`insert into public.tenant_jobs (household_id, kind, idempotency_key, payload) values (${x.hid}, 'sync', ${"retry:" + x.hid}, '{}')`;
    const [c] = (await take()).filter((j) => j.idempotency_key === "retry:" + x.hid);
    const owner = (await cpAdmin()`select lease_owner from public.tenant_jobs where id = ${c!.id}`)[0]!.lease_owner as string;
    await failJob(worker, "jk_maintenance", c!.id, owner, "TENANT_UNAVAILABLE");
    const [r] = await cpAdmin()`select status, run_after > now() as later, last_error_code from public.tenant_jobs where id = ${c!.id}`;
    expect(r).toEqual({ status: "retry_scheduled", later: true, last_error_code: "TENANT_UNAVAILABLE" });
  });

  it("per-household hourly rollups: complete hours summarised from the household database's raw readings", async () => {
    const x = await withHistory("roll", 2);
    const out = await mt.rollupTenant(ctx, x.hid);
    expect(out.complete).toBe(true);
    expect(out.upserted).toBeGreaterThanOrEqual(2);
    const hours = await inTenant(x.hid, x.db, (tx) => tx`select h.hour_start, h.readings,
        (select count(*)::int from public.sensor_readings r where r.device_id = h.device_id and r.sampled_at >= h.hour_start and r.sampled_at < h.hour_start + interval '1 hour') raw
      from public.sensor_hourly h order by 1`, "maint");
    expect(hours.length).toBeGreaterThanOrEqual(2);
    for (const r of hours) expect(r.readings).toBe(r.raw);            // every summarised hour matches its raw readings
    const runs = await inTenant(x.hid, x.db, (tx) => tx`select task, status from public.maintenance_runs order by id`, "maint");
    expect(runs.some((r) => r.task === "rollup" && r.status === "ok")).toBe(true);
    // idempotent: a second pass has nothing to do and changes nothing
    const again = await mt.rollupTenant(ctx, x.hid);
    expect(again.processed).toBe(0);
  }, 120_000);

  it("Phase 4 equivalence: analytics with rollups equal the raw reference path on a household database", async () => {
    const x = await withHistory("equiv", 3);
    await mt.rollupTenant(ctx, x.hid);
    const { householdAnalytics } = await import("@/lib/server/analytics/service");
    const user = { id: x.admin, email: "a@t45.local", displayName: "", emailVerified: true, systemRole: "user", locale: "en",
                   membership: { householdId: x.hid, householdName: "Home", role: "admin" } };
    const { parseRange } = await import("@/lib/domain/analytics");
    const pr = parseRange({ range: "7d" });
    if (!pr.ok) throw new Error("range");
    const range = pr.value;
    const rolled = await householdAnalytics(user as never, range);
    process.env.ANALYTICS_ROLLUPS = "off";
    let raw;
    try { raw = await householdAnalytics(user as never, range); } finally { delete process.env.ANALYTICS_ROLLUPS; }
    const pick = (a: typeof rolled) => a.coverage && a.coverage.reason === null
      ? { connected: Math.round(a.coverage.connectedMs / 1000), monitored: Math.round(a.coverage.monitoredMs / 1000), gaps: a.coverage.interruptions, used: a.coverage.readingsUsed }
      : a.coverage;
    expect(pick(rolled)).toEqual(pick(raw));
    if (process.env.JK_TEST_VERBOSE) console.log(JSON.stringify({ agg: rolled.aggregation, n: rolled.sensor.buckets.length, src: rolled.source, dev: rolled.device?.kind, rawAgg: raw.aggregation, rawN: raw.sensor.buckets.length }));
    expect(rolled.aggregation.series.mode).not.toBe("raw");
    const sum = (a: typeof rolled) => a.sensor.buckets.reduce((s, b) => s + ((b as { n?: number }).n ?? 0), 0);
    expect(sum(rolled)).toBe(sum(raw));
  }, 120_000);

  it("platform synchronisation: versioned snapshots replace by key; replays and older snapshots never double count", async () => {
    const x = await withHistory("sync", 2);
    await mt.rollupTenant(ctx, x.hid);
    const s1 = await mt.syncTenant(ctx, x.hid);
    expect(s1.applied).toBe(true);
    const count = async () => (await cpAdmin()`select count(*)::int n, coalesce(sum(readings), 0)::int r from public.platform_tenant_hours where household_id = ${x.hid}`)[0]!;
    const c1 = await count();
    expect(c1.n).toBeGreaterThanOrEqual(2);
    // the projection carries no raw readings: only hourly coverage counters
    const cols = (await cpAdmin()`select column_name from information_schema.columns where table_name = 'platform_tenant_hours'`).map((r) => r.column_name as string);
    expect(cols).not.toContain("mq6_adc");
    // a second synchronisation replaces (same totals), never adds
    const s2 = await mt.syncTenant(ctx, x.hid);
    expect(s2.applied).toBe(true);
    expect(BigInt(s2.version) > BigInt(s1.version)).toBe(true);
    expect(await count()).toEqual(c1);
    // an older snapshot delivered late is ignored
    const snap = await mt.maintTx(ctx, x.hid, async (tx) => (await tx`select jk_tenant.platform_snapshot(now() - interval '32 days') as s`)[0]!.s);
    const old = { ...snap, version: String(BigInt(s1.version) - 1n) };
    const r = await mt.applySnapshot(ctx, x.hid, old, x.db);
    expect(r).toMatchObject({ applied: false, reason: "stale" });
    expect(await count()).toEqual(c1);
    // a snapshot of another household is refused
    await expect(mt.applySnapshot(ctx, x.hid, { ...snap, householdId: crypto.randomUUID() }, x.db)).rejects.toThrow("TENANT_IDENTITY_MISMATCH");
  }, 120_000);

  it("a failing household does not block the others (fairness, per-household back-off)", async () => {
    const good = await withHistory("fair-ok", 1);
    const bad = await withHistory("fair-bad", 1);
    // the bad household's maintenance credential no longer works (e.g. a rotation that was not completed)
    await cpAdmin()`update public.tenant_credentials set ciphertext = ciphertext || '\\x00'::bytea where household_id = ${bad.hid} and purpose = 'maintenance' and retired_at is null`;
    const res = await mt.maintenancePass(ctx, { only: [good.hid, bad.hid], concurrency: 2 });
    const byHid = new Map(res.map((r) => [r.hid, r]));
    expect(byHid.get(good.hid)?.ok).toBe(true);
    expect(byHid.get(bad.hid)?.ok).toBe(false);
    expect(byHid.get(bad.hid)?.code).toMatch(/TENANT_SECRET_INVALID|TENANT_/);
    const [st] = await cpAdmin()`select consecutive_failures, next_attempt_at > now() as backing_off, last_error_code from public.tenant_maintenance where household_id = ${bad.hid}`;
    expect(st).toMatchObject({ consecutive_failures: 1, backing_off: true });
    // the bad household is not retried before its back-off; the good one is due again
    const again = await mt.maintenancePass(ctx, { only: [good.hid, bad.hid] });
    expect(again.map((r) => r.hid)).toEqual([good.hid]);
  }, 120_000);

  it("device outbox jobs are applied by the maintenance worker (attach, then release with quarantine of late readings)", async () => {
    const x = await newHousehold("outbox");
    const res = await provisionTenant(provisionCtx(), x.hid);
    const eng = await newUser("outbox-eng");
    const [dev] = await cpAdmin()`insert into public.devices (serial, kind, name) values (${"JK-OB" + Math.floor(Math.random() * 1e6)}, 'physical', 'Outbox') returning id::text`;
    void eng;
    await cpAdmin()`update public.devices set household_id = ${x.hid}, state = 'active', paired_at = now() - interval '1 minute' where id = ${dev!.id}`;
    const ran = async () => { for (let i = 0; i < 10; i++) { const r = await mt.runDeviceJobs(ctx, 50); if (!r.claimed) break; } };
    await ran();
    const [att] = await inTenant(x.hid, res.database, (tx) => tx`select state::text, assignment_generation::int g from public.devices where id = ${dev!.id}`);
    expect(att).toEqual({ state: "active", g: 1 });
    await inTenant(x.hid, res.database, (tx) => tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, assignment_generation)
      values (${x.hid}, ${dev!.id}, 'o1', 1, now() - interval '30 seconds', 1), (${x.hid}, ${dev!.id}, 'o1', 2, now() + interval '5 seconds', 1)`);
    await cpAdmin()`update public.devices set household_id = null, state = 'unpaired' where id = ${dev!.id}`;
    await ran();
    const [rel] = await inTenant(x.hid, res.database, (tx) => tx`select state::text from public.devices where id = ${dev!.id}`);
    expect(rel!.state).toBe("unpaired");
    const kept = await inTenant(x.hid, res.database, (tx) => tx`select sequence_number::int s from public.sensor_readings where device_id = ${dev!.id}`);
    const q = await inTenant(x.hid, res.database, (tx) => tx`select sequence_number::int s, reason from public.telemetry_quarantine where device_id = ${dev!.id}`);
    expect(kept.map((r) => r.s)).toEqual([1]);
    expect(q).toEqual([{ s: 2, reason: "after_release" }]);
    const jobs = await cpAdmin()`select kind, status from public.tenant_jobs where payload ->> 'deviceId' = ${dev!.id} order by id`;
    expect(jobs).toEqual([{ kind: "device_attach", status: "succeeded" }, { kind: "device_release", status: "succeeded" }]);
  }, 120_000);
});
