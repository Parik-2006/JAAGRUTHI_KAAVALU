/* Phase 4.5 benchmark: database-per-household tenancy, Scenarios A–E (Section 7 of the Phase 4.5 brief).
 *
 *   node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-tenancy.ts [--tenants=25] [--days=30] [--out=file.json]
 *
 * Runs on the THROWAWAY tenancy harness only: control plane jk45_control_test and test household
 * databases jk_tt_<16 hex> (created by tests/tenancy/global-setup.ts, removed with its teardown, which
 * also disables the test logins). Never touches jk_dev. Synthetic data only. PostgreSQL is never
 * restarted and OS caches are not flushed: "cold" means a new connection pool / first call, not a
 * cold disk. Run it ALONE (no browser suites, no other test runs). */
import fs from "node:fs";
import os from "node:os";
import postgres from "postgres";
import setup from "../tests/tenancy/global-setup";

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const TENANTS = Number(arg("tenants", "25"));
const DAYS = Number(arg("days", "30"));
const OUT = arg("out", "docs/database/benchmarks/phase4-5-tenancy-benchmark.json");
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const R: Record<string, unknown> = {};

const now = () => performance.now();
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
  const r = (v: number) => Math.round(v * 10) / 10;
  return { n: s.length, median: r(q(0.5)), p95: s.length >= 20 ? r(q(0.95)) : null, min: r(s[0]!), max: r(s[s.length - 1]!) };
};
async function time<T>(fn: () => Promise<T>) { const t = now(); const v = await fn(); return { ms: now() - t, v }; }
/** like repeat(), but a failure is recorded as the result (with the error code) instead of aborting the run */
async function attempt(n: number, fn: () => Promise<unknown>) {
  try { return await repeat(n, fn); } catch (e) { const x = e as { code?: string; message?: string }; return { failed: true, error: x.code ?? x.message ?? String(e) }; }
}
async function repeat(n: number, fn: () => Promise<unknown>) { const xs: number[] = []; for (let i = 0; i < n; i++) xs.push((await time(fn)).ms); return stats(xs); }
const mb = (b: number) => Math.round((b / 1_048_576) * 100) / 100;

async function main() {
  const teardown = await setup();
  if (!teardown) throw new Error("TEST_DATABASE_URL is not set");
  // every pool this process opens, closed before teardown drops the test databases (also after a failure)
  const closers: (() => Promise<unknown>)[] = [];
  try {
    // re-read the harness setup() just wrote, before fixtures (which capture it) are imported
    const { reloadHarness, applyHarnessEnv } = await import("../tests/tenancy/harness");
    const harness = reloadHarness();
    applyHarnessEnv(harness);
    const fx = await import("../tests/tenancy/fixtures");
    const { provisionTenant, migrateTenant } = await import("../src/lib/server/tenancy/provision");
    const { runProvisionJobs } = await import("../src/lib/server/tenancy/worker");
    const mt = await import("../src/lib/server/tenancy/maintenance");
    const { TenantPoolManager, setTenantPools, tenantPools } = await import("../src/lib/server/tenancy/pools");
    const { tenantUserTx } = await import("../src/lib/server/tenancy/router");
    const queries = await import("../src/lib/server/queries");
    const { householdAnalytics } = await import("../src/lib/server/analytics/service");
    const { parseRange } = await import("../src/lib/domain/analytics");
    const platform = await import("../src/lib/server/platform");
    const { asUser, db } = await import("../src/lib/server/db");
    const admin = fx.cpAdmin();
    const worker = postgres(harness.workerUrl, { max: 4, onnotice: () => {} });
    const maint = { control: worker, server: harness.server, pools: new TenantPoolManager(), env: { ...process.env, TENANT_SECRET_KEYS: harness.secretKeys }, owner: "bench" };
    closers.push(() => maint.pools.shutdown(), () => tenantPools().shutdown(), () => worker.end({ timeout: 2 }), () => db().end({ timeout: 2 }), () => fx.closeFixtures());
    // a cold pool state: the previous manager is shut down first (household logins have CONNECTION LIMIT 10,
    // so abandoned idle pools would otherwise exhaust a household's connections)
    const freshPools = async () => { await tenantPools().shutdown(); setTenantPools(new TenantPoolManager()); };
    const range = (r: string) => { const p = parseRange({ range: r }); if (!p.ok) throw new Error(r); return p.value; };
    const member = (id: string, hid: string) => ({ id, email: "b@t45.local", displayName: "", emailVerified: true, systemRole: "user", locale: "en",
      membership: { householdId: hid, householdName: "Home", role: "admin" } }) as never;

    const [pg] = await admin`select version() v, current_setting('max_connections') mc, current_setting('shared_buffers') sb`;
    R.environment = { node: process.version, os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model, cores: os.cpus().length,
      memoryGB: Math.round(os.totalmem() / 1e9 * 10) / 10, freeMemoryGB: Math.round(os.freemem() / 1e9 * 10) / 10,
      postgres: String(pg!.v).split(",")[0], maxConnections: Number(pg!.mc), sharedBuffers: pg!.sb, measuredAt: new Date().toISOString(),
      poolLimits: tenantPools().limits };
    const tenantConns = async () => Number((await admin`select count(*) n from pg_stat_activity where datname like 'jk\\_tt\\_%'`)[0]!.n);

    /** a registered physical device attached in the household database, `perDay` readings/day for `days` days */
    async function seedDevice(hid: string, dbName: string, tag: string, days: number, intervalS: number) {
      const serial = `JK-B${tag.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)}${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const [dv] = await admin`insert into public.devices (serial, household_id, kind, state, paired_at) values (${serial}, ${hid}, 'physical', 'active', now() - make_interval(days => ${days + 1}))
        returning id, assignment_generation g`;
      const c = await fx.credentials(hid);
      const conn = fx.tenantConn(dbName, c.runtime.login, c.runtime.password);
      const perDay = Math.round(86_400 / intervalS);
      try {
        await conn.begin(async (tx) => {
          await tx.unsafe("set local role jk_tenant_service");
          await tx`select jk_tenant.attach_device(${dv!.id}::uuid, ${serial}, 'physical', 'Kitchen', 'fw', false, now() - make_interval(days => ${days + 1}), ${dv!.g})`;
        });
        for (let d = days; d >= 1; d--) {            // one-day chunks, server-side
          await conn.begin(async (tx) => {
            await tx.unsafe("set local role jk_tenant_service");
            await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc,
                temperature_celsius, humidity_percent, sensor_uptime_s, assignment_generation)
              select ${hid}, ${dv!.id}, 'b' || ${d}, i, date_trunc('hour', now()) - make_interval(days => ${d}) + make_interval(secs => i * ${intervalS}::float8),
                     240 + (i % 9), 770 + (i % 5), 27.0 + (i % 3), 45.0, i, ${dv!.g}
                from generate_series(0, ${perDay - 1}) i`;
          });
        }
      } finally { await conn.end(); }
      return { dev: dv!.id as string, readings: days * perDay };
    }
    async function rollupAll(hid: string) {
      let processed = 0, batches = 0;
      for (let i = 0; i < 200; i++) { const r = await mt.rollupTenant(maint, hid, { budgetMs: 60_000, maxBatches: 500 }); processed += r.processed; batches += r.batches; if (r.complete) break; }
      return { processed, batches };
    }

    // ------------------------------------------------------------ A: single household
    log("A: single household");
    const a = await fx.newHousehold("bench-a");
    const prov = await time(() => provisionTenant(fx.provisionCtx(), a.hid));
    const [sz] = await admin`select pg_database_size(${prov.v.database}) b`;
    await seedDevice(a.hid, prov.v.database, "a1", 1, 2.5);
    await rollupAll(a.hid);
    const ua = member(a.admin, a.hid);
    await freshPools();
    const cold = await time(() => queries.householdStatus(ua));
    const warm = await repeat(30, () => queries.householdStatus(ua));
    const routedSelect1 = await repeat(50, () => tenantUserTx(a.admin, a.hid, (tx) => tx`select 1`));
    const controlSelect1 = await repeat(50, () => asUser(a.admin, (tx) => tx`select 1`));
    const coldPools: number[] = [];
    for (let i = 0; i < 10; i++) { await freshPools(); coldPools.push((await time(() => tenantUserTx(a.admin, a.hid, (tx) => tx`select 1`))).ms); }
    R.A = { provisioningMs: Math.round(prov.ms), emptyHouseholdDatabaseMB: mb(Number(sz!.b)), readings: 34_560,
      householdStatus: { coldPoolFirstCallMs: Math.round(cold.ms), warm }, routedSelect1Warm: routedSelect1, controlPlaneSelect1Warm: controlSelect1,
      coldPoolAcquisitionSelect1: stats(coldPools), analytics24h: await repeat(10, () => householdAnalytics(ua, range("24h"))) };

    // ------------------------------------------------------------ B: firmware rate, 30 days
    log(`B: firmware rate, ${DAYS} days at 2.5 s`);
    const b = await fx.newHousehold("bench-b");
    const pb = await provisionTenant(fx.provisionCtx(), b.hid);
    const seedB = await time(() => seedDevice(b.hid, pb.database, "b1", DAYS, 2.5));
    log(`B: seeded ${seedB.v.readings} readings in ${Math.round(seedB.ms)} ms; rolling up`);
    const roll = await time(() => rollupAll(b.hid));
    log(`B: rollup ${Math.round(roll.ms)} ms; analytics`);
    const ub = member(b.admin, b.hid);
    const an = async (r: string) => {
      const hybrid = await attempt(5, () => householdAnalytics(ub, range(r)));
      log(`B: ${r} hybrid ${JSON.stringify(hybrid)}`);
      process.env.ANALYTICS_ROLLUPS = "off";
      let raw;
      try { raw = await attempt(3, () => householdAnalytics(ub, range(r))); } finally { delete process.env.ANALYTICS_ROLLUPS; }
      log(`B: ${r} raw ${JSON.stringify(raw)}`);
      return { hybrid, raw };
    };
    const a7 = await an("7d"), a30 = await an("30d");
    const [szb] = await admin`select pg_database_size(${pb.database}) b`;
    const sizes = await mt.maintTx(maint, b.hid, (tx) => tx`select pg_total_relation_size('public.sensor_readings') r, pg_total_relation_size('public.sensor_hourly') h`);
    R.B = { readings: seedB.v.readings, seedMs: Math.round(seedB.ms), rollup: { ms: Math.round(roll.ms), hours: roll.v.processed, batches: roll.v.batches,
        readingsPerSecond: Math.round(seedB.v.readings / (roll.ms / 1000)) },
      analytics7d: a7, analytics30d: a30, databaseMB: mb(Number(szb!.b)), rawMB: mb(Number(sizes[0]!.r)), hourlyMB: mb(Number(sizes[0]!.h)),
      phase4Reference: "Phase 4 report (same machine, shared mode, 1,036,800 readings): 30-day 8,438 ms raw -> 68 ms hybrid; 7-day 1,630 ms -> 50 ms (medians)" };

    // ------------------------------------------------------------ C: many households
    log(`C: ${TENANTS} households (provisioned through the durable job queue)`);
    const made: { hid: string; admin: string }[] = [];
    for (let i = 0; i < TENANTS; i++) made.push(await fx.newHousehold(`bench-c${i}`));
    const provTimes: number[] = [];
    const queue = await time(async () => {
      for (let i = 0; i < 100; i++) {
        const t = now();
        const r = await runProvisionJobs(fx.provisionCtx(), "bench", 1);
        if (!r.length) break;
        provTimes.push(now() - t);
      }
    });
    const dbs = await admin`select household_id::text h, database_name d, status from public.tenant_databases where household_id = any(${made.map((m) => m.hid)}::uuid[])`;
    const ready = dbs.filter((r) => r.status === "ready");
    for (const [i, r] of ready.entries()) await seedDevice(r.h as string, r.d as string, `c${i}`, 1, 10);
    const totalSize = await admin`select coalesce(sum(pg_database_size(d.datname)), 0) b from pg_database d where d.datname like 'jk\\_tt\\_%'`;
    await freshPools();
    const users = made.filter((m) => ready.some((r) => r.h === m.hid)).map((m) => member(m.admin, m.hid));
    const peak = { conns: 0, waiting: 0, inFlight: 0 };
    const sampler = setInterval(() => {
      const st = tenantPools().stats(); peak.waiting = Math.max(peak.waiting, st.waiting + st.waitingForPool); peak.inFlight = Math.max(peak.inFlight, st.inFlight);
      void tenantConns().then((n) => { peak.conns = Math.max(peak.conns, n); });
    }, 50);
    const conc = await time(() => Promise.allSettled(users.map((u) => householdAnalytics(u, range("24h")))));
    const conc2 = await time(() => Promise.allSettled(users.map((u) => queries.householdStatus(u))));
    // Phase 5.2: every status request timed on its own, with its outcome; then an over-capacity burst (3 requests per
    // household at once, more than the global in-flight limit) that must wait within the bound or be refused, never hang.
    const timed = (u: (typeof users)[number]) => { const t = now(); return queries.householdStatus(u).then(() => ({ ms: now() - t, code: "ok" }),
      (e: unknown) => ({ ms: now() - t, code: String((e as { code?: string })?.code ?? (e as Error)?.message) })); };
    const dist = (xs: { code: string }[]) => xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x.code]: (m[x.code] ?? 0) + 1 }), {});
    const sat0 = tenantPools().stats().saturationEvents;
    const each = await time(() => Promise.all(users.map(timed)));
    const burst = await time(() => Promise.all([...users, ...users, ...users].map(timed)));
    const sat1 = tenantPools().stats();
    R.C2 = { limits: sat1.limits,
      concurrentStatusPerRequest: { requests: each.v.length, wallMs: Math.round(each.ms), outcomes: dist(each.v), latencyMs: stats(each.v.map((x) => x.ms)) },
      overCapacityBurst: { requests: burst.v.length, wallMs: Math.round(burst.ms), outcomes: dist(burst.v), latencyMs: stats(burst.v.map((x) => x.ms)),
        httpEquivalent: Object.fromEntries(Object.entries(dist(burst.v)).map(([k, v]) => [k === "ok" ? "200" : /^TENAN(T|CY)_/.test(k) ? "503" : "500", v])) },
      saturationEventsDuringBursts: sat1.saturationEvents - sat0 };
    clearInterval(sampler);
    const poolStats = tenantPools().stats();
    // idle eviction
    await tenantPools().evictIdle(Date.now() + tenantPools().limits.idleMs + 1);
    const afterEvict = tenantPools().stats().cachedPools;
    // failure isolation: one household database refuses connections
    // the household of users[0] (outcomes[0] below): ready[] and users[] are not in the same order (Phase 5.2 fix)
    const victimHid = made.find((m) => ready.some((r) => r.h === m.hid))!.hid;   // users[0] is built from this household
    const victim = ready.find((r) => r.h === victimHid)!;
    await admin.unsafe(`alter database "${victim.d as string}" allow_connections false`);
    await admin`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${victim.d as string}`;
    await freshPools();
    const iso = await time(() => Promise.allSettled(users.map((u) => queries.householdStatus(u))));
    const failFast = await repeat(5, () => queries.householdStatus(users[0]!).catch(() => null));
    await admin.unsafe(`alter database "${victim.d as string}" allow_connections true`);
    const outcomes = iso.v.map((r) => r.status);
    R.C = { tenants: TENANTS, ready: ready.length, provisioningPerHouseholdMs: stats(provTimes), queueTotalMs: Math.round(queue.ms),
      householdDatabasesTotalMB: mb(Number(totalSize[0]!.b)),
      concurrentAnalytics24h: { households: users.length, wallMs: Math.round(conc.ms), failed: conc.v.filter((r) => r.status === "rejected").length,
        rejections: [...new Set(conc.v.flatMap((r) => (r.status === "rejected" ? [String((r.reason as { code?: string })?.code ?? (r.reason as Error)?.message)] : [])))] },
      concurrentStatus: { wallMs: Math.round(conc2.ms), failed: conc2.v.filter((r) => r.status === "rejected").length },
      peakHouseholdConnections: peak.conns, peakWaiting: peak.waiting, peakInFlight: peak.inFlight, poolStatsAfter: { cachedPools: poolStats.cachedPools, evictions: poolStats.evictions, saturationEvents: poolStats.saturationEvents },
      cachedPoolsAfterIdleEviction: afterEvict,
      failureIsolation: { unreachable: 1, others: users.length - 1, othersSucceeded: outcomes.slice(1).filter((s) => s === "fulfilled").length,
        unreachableFailed: outcomes[0] === "rejected", failFastWhileBackingOffMs: failFast } };

    // ------------------------------------------------------------ D: platform synchronisation
    log("D: platform synchronisation");
    const all = [a.hid, b.hid, ...ready.map((r) => r.h as string)];
    const rss0 = process.memoryUsage().rss;
    const pass1 = await time(() => mt.maintenancePass(maint, { only: all, limit: all.length, rollup: true, sync: true, concurrency: 4 }));
    const syncOnly = await time(() => mt.maintenancePass(maint, { only: all, limit: all.length, rollup: false, sync: true, concurrency: 4 }));
    const rowsAfter1 = (await admin`select count(*)::int n, coalesce(sum(readings), 0)::bigint r from public.platform_tenant_hours`)[0]!;
    await mt.maintenancePass(maint, { only: all, limit: all.length, rollup: false, sync: true, concurrency: 4 });
    const rowsAfter2 = (await admin`select count(*)::int n, coalesce(sum(readings), 0)::bigint r from public.platform_tenant_hours`)[0]!;
    const sysId = await fx.newUser("bench-sys");
    await admin`update public.profiles set system_role = 'system_admin' where id = ${sysId}`;
    const sys = { id: sysId, systemRole: "system_admin" } as never;
    await admin`update public.platform_tenant_snapshots set synced_at = now() - interval '3 hours' where household_id = ${b.hid}`;
    const staleBefore = (await platform.tenancyInfrastructure(sys)).sync;
    const recover = await time(() => mt.maintenancePass(maint, { only: [b.hid], rollup: false, sync: true }));
    const staleAfter = (await platform.tenancyInfrastructure(sys)).sync;
    R.D = { households: all.length, rollupAndSyncPassMs: Math.round(pass1.ms), syncOnlyPassMs: Math.round(syncOnly.ms),
      perHouseholdSyncMs: Math.round(syncOnly.ms / all.length), failures: pass1.v.filter((x) => !x.ok).length,
      duplicateSync: { before: rowsAfter1, after: rowsAfter2, identical: rowsAfter1.n === rowsAfter2.n && String(rowsAfter1.r) === String(rowsAfter2.r) },
      dashboard: { overview: await repeat(10, () => platform.platformOverview(sys)), deviceHours7d: await repeat(10, () => platform.fleetConnectivity(sys, range("7d"))),
        infrastructure: await repeat(10, () => platform.tenancyInfrastructure(sys)), researchSummary30d: await repeat(5, () => platform.researchSummary(sys, range("30d"))) },
      staleRecovery: { before: staleBefore, after: staleAfter, ms: Math.round(recover.ms) },
      workerRssDeltaMB: mb(process.memoryUsage().rss - rss0), processRssMB: mb(process.memoryUsage().rss) };

    // ------------------------------------------------------------ E: maintenance
    log("E: maintenance");
    const back = await time(() => mt.backfillTenant(maint, b.hid, { windowHours: 24 * 7, dryRun: true }));
    // a statement timeout here (slow machine, 800k eligible rows) is recorded as the result, not a crash (Phase 5.2)
    const ret = await attempt(3, () => mt.retentionTenant(maint, b.hid, { days: 7, execute: false }));
    const retOut = await mt.retentionTenant(maint, b.hid, { days: 7, execute: false }).catch((e: { code?: string }) => ({ failed: true, error: e.code ?? String(e) }));
    const migs: number[] = [];
    for (const h of all) migs.push((await time(() => migrateTenant(fx.provisionCtx(), h))).ms);
    R.E = { rollupThroughput: R.B && (R.B as { rollup: unknown }).rollup, backfillDryRun7dMs: Math.round(back.ms), backfill: back.v,
      retentionDryRun7d: { timing: ret, result: retOut }, schemaMigrationCheckPerHousehold: stats(migs),
      provisioningQueue: { jobs: provTimes.length, perJob: stats(provTimes) } };

  } finally {
    fs.mkdirSync(OUT.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(R, (_k, v) => (typeof v === "bigint" ? Number(v) : v), 2));
    log(`results written to ${OUT}`);
    for (const close of closers) await close().catch(() => {});
    await teardown();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => process.exit());
