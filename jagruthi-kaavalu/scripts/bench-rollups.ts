/* Phase 4 rollup benchmark. Creates (or re-creates) the ISOLATED database `jk_bench_p4` on the same
 * LOCAL PostgreSQL server as DATABASE_URL, applies all migrations, provisions throwaway restricted
 * logins (jk_app_bench, jk_worker_bench), seeds synthetic telemetry server-side in one-day chunks,
 * and measures the real analytics service with the Phase 3 raw path (ANALYTICS_ROLLUPS=off) and the
 * Phase 4 hybrid path (on) on IDENTICAL data, plus worker, backfill, ingestion and storage costs.
 *
 *   node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-rollups.ts [--days=30] [--keep] [--out=file.json]
 *
 * Scenarios: A small (1 device, 1 day, 2.5 s); B previous rate (10 s, 30 days, stored WITHOUT marks
 * to measure the backfill); C firmware rate (2.5 s, 30 days, ~1.04 M readings); D multi-household
 * (8 devices at 10 s for 7 days with different completeness, 2 never reported, 1 unpaired, 1 virtual).
 * Never touches jk_dev: the only database dropped is the one named exactly jk_bench_p4, on localhost.
 * Synthetic data only. OS and PostgreSQL caches are NOT flushed (PostgreSQL is never restarted):
 * "first" is the first call on fresh connections, not a cold-disk measurement. */
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { loadEnv } from "./env";
import { migrate } from "./migrate";
import { provisionLoginRoles } from "./db-roles";
import { backfill, processDirty, validate } from "./analytics-rollup";

loadEnv();
const BENCH = "jk_bench_p4";
const base = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1", "::1"].includes(base.hostname)) throw new Error("benchmark refused: DATABASE_URL is not a local server");
const benchUrl = new URL(base); benchUrl.pathname = `/${BENCH}`;
const adminUrl = new URL(base); adminUrl.pathname = "/postgres";
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const DAYS = Number(arg("days", "30"));
const OUT = arg("out", "docs/database/benchmarks/phase4-rollup-benchmark.json");
const results: Record<string, unknown> = {};
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

async function seed() {
  const admin = postgres(adminUrl.toString(), { onnotice: () => {}, max: 1 });
  await admin.unsafe(`drop database if exists ${BENCH} with (force)`);
  await admin.unsafe(`create database ${BENCH}`);
  await admin.end();
  await migrate(benchUrl.toString(), false, () => {});
  const appPw = randomBytes(18).toString("base64url"), workerPw = randomBytes(18).toString("base64url");
  await provisionLoginRoles(benchUrl.toString(), [
    { name: "jk_app_bench", password: appPw, memberOf: ["authenticated", "jk_service"] },
    { name: "jk_worker_bench", password: workerPw, memberOf: ["jk_maintenance"] },
  ], () => {});
  const login = (u: string, p: string) => { const x = new URL(benchUrl); x.username = u; x.password = p; return x.toString(); };
  const sql = postgres(benchUrl.toString(), { onnotice: () => {}, max: 1 });
  const user = async (e: string) => (await sql`insert into auth.users (email, email_confirmed_at) values (${e}, now()) returning id`)[0]!.id as string;
  const hh = async (name: string, adminId: string, demo = true) => {
    const [h] = await sql`insert into public.households (name, created_by, is_demonstration) values (${name}, ${adminId}, ${demo}) returning id`;
    await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${adminId}, 'admin')`;
    return h!.id as string;
  };
  const dev = async (hid: string | null, interval: number, firmware = "1.2.0", kind = "physical") => {
    const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at, firmware_version)
      values (${"JK-P4" + randomBytes(4).toString("hex").toUpperCase()}, ${kind}, ${hid}, ${hid ? "active" : "unpaired"},
              ${hid ? new Date(Date.now() - (DAYS + 1) * 86_400_000) : null}, ${hid ? new Date() : null}, ${firmware}) returning id`;
    await sql`insert into public.device_status (device_id, household_id, sample_interval_ms, mq6_threshold, mq2_threshold, mq6_valid, mq2_valid)
      values (${d!.id}, ${hid}, ${interval}, 339, 1007, true, true)`;
    return d!.id as string;
  };
  /** Readings every `rate` s for `days` days ending now, inserted one day per statement. */
  const fill = async (hid: string, did: string, rate: number, days: number, opts: { dropEvery?: number } = {}) => {
    const perDay = Math.round(86_400 / rate);
    const t: number[] = [];
    for (let day = 0; day < days; day++) {
      const s = process.hrtime.bigint();
      await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, temperature_celsius, humidity_percent, dht22_valid)
        select ${hid}, ${did}, 'bench', ${day * perDay} + g, now() - make_interval(days => ${days - day}) + make_interval(secs => g * ${rate}::float8),
               230 + (g % 60), 760 + (g % 40), g % 400 <> 0, true, 24 + (g % 80) / 10.0, 50 + (g % 30), g % 997 <> 0
          from generate_series(0, ${perDay - 1}::int) g
         where ${opts.dropEvery ?? 0} = 0 or (g / 360) % ${opts.dropEvery ?? 1} <> 0`;   // optional outages
      t.push(Number(process.hrtime.bigint() - s) / 1e6);
    }
    return t;
  };
  const people = { A: await user("a@bench.local"), B: await user("b@bench.local"), C: await user("c@bench.local") };
  const A = await hh("Scenario A (small)", people.A), B = await hh("Scenario B (10 s)", people.B), C = await hh("Scenario C (2.5 s)", people.C);
  const dA = await dev(A, 2500), dB = await dev(B, 10_000), dC = await dev(C, 2500);
  log("seeding scenario C (2.5 s, firmware rate) in one-day chunks ...");
  const chunkMs = await fill(C, dC, 2.5, DAYS);
  results.seedChunkMs = { median: chunkMs.sort((a, b) => a - b)[Math.floor(chunkMs.length / 2)], rowsPerChunk: 34_560 };
  await fill(A, dA, 2.5, 1);
  // scenario B: stored as pre-Phase-4 history (no marks), so the backfill can be measured
  await sql`alter table public.sensor_readings disable trigger sensor_readings_rollup_mark`;
  try { await fill(B, dB, 10, DAYS); } finally { await sql`alter table public.sensor_readings enable trigger sensor_readings_rollup_mark`; }
  await sql`update public.rollup_state set backfill_enqueued_from = backfill_boundary`;
  // scenario D: 8 households with different completeness, firmware versions and states
  const D: { hid: string; admin: string; dev: string }[] = [];
  for (let i = 0; i < 8; i++) {
    const a = await user(`d${i}@bench.local`); const h = await hh(`Scenario D household ${i + 1}`, a);
    const d = await dev(h, 10_000, ["1.2.0", "1.2.0", "1.1.4", null][i % 4] as string);
    await fill(h, d, 10, 7, { dropEvery: [0, 2, 3, 5, 0, 7, 0, 11][i] });
    D.push({ hid: h, admin: a, dev: d });
  }
  for (let i = 0; i < 2; i++) { const a = await user(`never${i}@bench.local`); await dev(await hh(`Never reported ${i + 1}`, a), 2500, "1.2.0"); }
  await dev(null, 2500, "1.2.0");                                   // provisioned, unpaired
  const va = await user("virtual@bench.local"); await dev(await hh("Practice only", va), 2500, "virtual-1.0", "virtual");
  await sql`analyze`;
  const [c] = await sql`select (select count(*) from public.sensor_readings)::int readings, (select count(*) from public.households)::int households,
    (select count(*) from public.devices)::int devices, (select count(*) from public.sensor_hourly_dirty)::int dirty_hours`;
  results.dataset = { ...c, days: DAYS, scenarioC: { rate_s: 2.5, readings: (await sql`select count(*)::int n from public.sensor_readings where device_id = ${dC}`)[0]!.n },
    scenarioB: { rate_s: 10, readings: (await sql`select count(*)::int n from public.sensor_readings where device_id = ${dB}`)[0]!.n } };
  await sql.end();
  return { app: login("jk_app_bench", appPw), worker: login("jk_worker_bench", workerPw), people, A, B, C, dC, D };
}

const ms = (t: bigint) => Number(t) / 1e6;
const stats = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return { median: +s[Math.floor(s.length / 2)]!.toFixed(1), p95: +s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!.toFixed(1), min: +s[0]!.toFixed(1), max: +s.at(-1)!.toFixed(1), runs: s.length }; };
async function measure(fn: () => Promise<unknown>, runs = 9) {
  const t0 = process.hrtime.bigint(); await fn(); const first = ms(process.hrtime.bigint() - t0);
  await fn();
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) { const t = process.hrtime.bigint(); await fn(); xs.push(ms(process.hrtime.bigint() - t)); }
  return { first: +first.toFixed(1), ...stats(xs) };
}

async function main() {
  results.host = { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGiB: +(os.totalmem() / 2 ** 30).toFixed(1), freeGiB: +(os.freemem() / 2 ** 30).toFixed(1), os: `${os.platform()} ${os.release()}`, node: process.version };
  const t0 = Date.now();
  const s = await seed();
  results.seedSeconds = Math.round((Date.now() - t0) / 1000);
  log(`seeded in ${results.seedSeconds} s: ${JSON.stringify(results.dataset)}`);
  process.env.DATABASE_URL = s.app;
  const { householdAnalytics } = await import("../src/lib/server/analytics/service");
  const { parseRange } = await import("../src/lib/domain/analytics");
  const { db, asService } = await import("../src/lib/server/db");
  results.postgres = ((await db()`select version()`)[0]!.version as string).split(",")[0];
  const worker = postgres(s.worker, { onnotice: () => {}, max: 1 });
  const superSql = postgres(benchUrl.toString(), { onnotice: () => {}, max: 1 });
  const u = (id: string, hid: string) => ({ id, membership: { householdId: hid, householdName: "", role: "admin" } }) as never;
  const r = (x: string) => { const p = parseRange({ range: x }); if (!p.ok) throw new Error(x); return p.value; };
  const run = (mode: "off" | "on", who: never, range: string) => { process.env.ANALYTICS_ROLLUPS = mode; return householdAnalytics(who, r(range), "physical"); };
  const timings: Record<string, unknown> = {};
  const scen = { A: u(s.people.A, s.A), B: u(s.people.B, s.B), C: u(s.people.C, s.C) };

  log("raw reference (Phase 3 path, ANALYTICS_ROLLUPS=off) ...");
  for (const [k, who] of Object.entries(scen)) for (const x of ["24h", "7d", "30d"]) {
    if (k === "A" && x !== "24h") continue;
    timings[`raw ${k} ${x}`] = await measure(() => run("off", who, x), x === "30d" && k === "C" ? 5 : 9);
    log(`raw ${k} ${x}: ${JSON.stringify(timings[`raw ${k} ${x}`])}`);
  }
  log("hybrid before any processing (every hour pending -> raw fallback) ...");
  timings["hybrid-unprocessed C 30d"] = await measure(() => run("on", scen.C, "30d"), 3);
  log(JSON.stringify(timings["hybrid-unprocessed C 30d"]));

  log("worker: processing all marked hours (scenarios A, C, D) ...");
  let t = process.hrtime.bigint();
  const p = await processDirty(worker, { limit: 500, maxBatches: 10_000 });
  results.worker = { ...p, ms: +ms(process.hrtime.bigint() - t).toFixed(0) };
  log(JSON.stringify(results.worker));
  log("backfill of scenario B (stored without marks) ...");
  t = process.hrtime.bigint();
  const b = await backfill(worker, { windowHours: 24, maxWindows: 400, limit: 500 });
  results.backfill = { ...b, ms: +ms(process.hrtime.bigint() - t).toFixed(0) };
  log(JSON.stringify(results.backfill));
  results.validation = await validate(worker, { from: new Date(Date.now() - (DAYS + 2) * 86_400_000), to: new Date(), sample: 2000 });
  log(`validation (stored vs recomputed from raw): ${JSON.stringify(results.validation)}`);
  await superSql`analyze`;

  log("hybrid (ANALYTICS_ROLLUPS=on) after processing ...");
  for (const [k, who] of Object.entries(scen)) for (const x of ["24h", "7d", "30d"]) {
    if (k === "A" && x !== "24h") continue;
    timings[`hybrid ${k} ${x}`] = await measure(() => run("on", who, x));
    log(`hybrid ${k} ${x}: ${JSON.stringify(timings[`hybrid ${k} ${x}`])}`);
  }
  const dTimes: Record<string, number[]> = { off: [], on: [] };
  for (const m of ["off", "on"] as const) for (const x of s.D) {
    const q = await measure(() => run(m, u(x.admin, x.hid), "7d"), 3);
    dTimes[m]!.push(q.median);
  }
  timings["D 7d (8 households, median of medians)"] = { raw: stats(dTimes.off!).median, hybrid: stats(dTimes.on!).median };

  log("equivalence on the benchmark data (both paths over the SAME fixed period) ...");
  const eq: Record<string, boolean | string> = {};
  const fixedNow = new Date(Date.now() - 120_000);
  const fixed = (x: string) => { const p = parseRange({ range: x }, fixedNow); if (!p.ok) throw new Error(x); return p.value; };
  for (const [k, who] of Object.entries(scen)) for (const x of ["24h", "7d", "30d"]) {
    if (k === "A" && x !== "24h") continue;
    process.env.ANALYTICS_ROLLUPS = "off"; const a = await householdAnalytics(who, fixed(x), "physical");
    process.env.ANALYTICS_ROLLUPS = "on"; const h = await householdAnalytics(who, fixed(x), "physical");
    const same = JSON.stringify([a.sensor, a.coverage]) === JSON.stringify([h.sensor, h.coverage]);
    eq[`${k} ${x}`] = same ? true : `differs: sensor ${JSON.stringify(a.sensor) === JSON.stringify(h.sensor)}, coverage ${JSON.stringify(a.coverage) === JSON.stringify(h.coverage)}`;
  }
  log(JSON.stringify(eq));
  results.equivalent = eq;
  const big = await run("on", scen.C, "30d");
  results.responseBytes = { "C 30d": JSON.stringify(big).length, aggregation: big.aggregation };
  results.timings = timings;

  log("ingestion impact: single-reading inserts as jk_service, trigger on vs off ...");
  const ins = async (n: number) => {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const t1 = process.hrtime.bigint();
      await asService((tx) => tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
        values (${s.C}, ${s.dC}, ${"ing" + randomBytes(3).toString("hex")}, ${i}, now(), 240, 770)`);
      xs.push(ms(process.hrtime.bigint() - t1));
    }
    return stats(xs);
  };
  await ins(30);
  const on1 = await ins(300);
  await superSql`alter table public.sensor_readings disable trigger sensor_readings_rollup_mark`;
  const off1 = await ins(300);
  await superSql`alter table public.sensor_readings enable trigger sensor_readings_rollup_mark`;
  const on2 = await ins(300);
  results.ingestion = { triggerOn: on1, triggerOff: off1, triggerOnAgain: on2 };
  log(JSON.stringify(results.ingestion));

  const [sz] = await superSql`select pg_total_relation_size('public.sensor_readings')::bigint raw, pg_total_relation_size('public.sensor_hourly')::bigint hourly,
    pg_total_relation_size('public.sensor_hourly_dirty')::bigint dirty, (select count(*) from public.sensor_hourly)::int hourly_rows,
    (select count(*) from public.sensor_readings)::int raw_rows, pg_database_size(current_database())::bigint db`;
  results.storage = { rawBytes: Number(sz!.raw), hourlyBytes: Number(sz!.hourly), dirtyBytes: Number(sz!.dirty), rawRows: sz!.raw_rows, hourlyRows: sz!.hourly_rows,
    dbBytes: Number(sz!.db), hourlyPctOfRaw: +((Number(sz!.hourly) / Number(sz!.raw)) * 100).toFixed(2) };
  log(JSON.stringify(results.storage));

  // plans for the two queries the hybrid 30-day path issues for the large device
  const plan = async (q: string) => (await superSql.unsafe(`explain (analyze, buffers, format text) ${q}`)).map((x) => x["QUERY PLAN"]).join("\n");
  results.plans = {
    rollupFetch: await plan(`select * from public.sensor_hourly where device_id = '${s.dC}' and household_id = '${s.C}' and hour_start >= now() - interval '30 days' and hour_start < now()`),
    rawEdgeHour: await plan(`select * from public.sensor_hour_summaries('${s.dC}', '${s.C}', date_bin('1 hour', now(), '2000-01-01 00:00+05:30'), now(), 90)`),
  };
  fs.mkdirSync(OUT.replace(/[^/\\]+$/, ""), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  log(`results written to ${OUT}`);
  await worker.end(); await superSql.end(); await db().end();
  if (!process.argv.includes("--keep")) {
    const admin = postgres(adminUrl.toString(), { onnotice: () => {}, max: 1 });
    await admin.unsafe(`drop database if exists ${BENCH} with (force)`);
    for (const role of ["jk_app_bench", "jk_worker_bench"]) await admin.unsafe(`drop role if exists ${role}`);
    await admin.end();
    log(`dropped ${BENCH} and its throwaway logins`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
