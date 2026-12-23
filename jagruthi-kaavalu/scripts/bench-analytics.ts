/* Phase 3 analytics benchmark. Creates (or re-creates) the ISOLATED database
 * `jk_analytics_bench` on the same LOCAL PostgreSQL server as DATABASE_URL, applies all
 * migrations, inserts synthetic data (≥100k readings), then measures the real analytics
 * service (executed as role `authenticated`, RLS on) and prints EXPLAIN ANALYZE plans.
 *
 *   node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-analytics.ts [--rate=10] [--profile] [--plans] [--plans-only] [--keep]
 *
 * Never touches jk_dev or any other database: the only database dropped is the one named
 * exactly jk_analytics_bench, and only on localhost. Synthetic data only. */
import os from "node:os";
import postgres from "postgres";
import { loadEnv } from "./env";
import { migrate } from "./migrate";

loadEnv();
const BENCH = "jk_analytics_bench";
const base = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1", "::1"].includes(base.hostname)) throw new Error("benchmark refused: DATABASE_URL is not a local server");
const benchUrl = new URL(base); benchUrl.pathname = `/${BENCH}`;
const adminUrl = new URL(base); adminUrl.pathname = "/postgres";
const args = new Set(process.argv.slice(2));
/** Seconds between synthetic readings of household A (default 10; the firmware samples every 2.5 s). */
const RATE = Number(process.argv.find((a) => a.startsWith("--rate="))?.slice(7) ?? 10);
const PER_DAY = Math.round(86_400 / RATE);

async function setup() {
  const admin = postgres(adminUrl.toString(), { onnotice: () => {}, max: 1 });
  await admin.unsafe(`drop database if exists ${BENCH} with (force)`);
  await admin.unsafe(`create database ${BENCH}`);
  await admin.end();
  await migrate(benchUrl.toString(), false, () => {});
  const sql = postgres(benchUrl.toString(), { onnotice: () => {}, max: 1 });
  const user = async (e: string) => (await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${e}, now(), ${sql.json({ full_name: e.split("@")[0] })}) returning id`)[0]!.id as string;
  const hh = async (name: string, adminId: string) => {
    const [h] = await sql`insert into public.households (name, created_by) values (${name}, ${adminId}) returning id`;
    await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${adminId}, 'admin')`;
    return h!.id as string;
  };
  const dev = async (hid: string, kind: "physical" | "virtual", days: number) => {
    const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at)
      values (${"JK-B" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${kind}, ${hid}, 'active', now() - ${days + " days"}::interval, now()) returning id`;
    await sql`insert into public.device_status (device_id, household_id, sample_interval_ms, mq6_threshold, mq2_threshold) values (${d!.id}, ${hid}, 2500, 339, 1007)`;
    return d!.id as string;
  };
  const aAdmin = await user("bench.admin.a@bench.local"); const bAdmin = await user("bench.admin.b@bench.local");
  const m1 = await user("bench.m1@bench.local"); const m2 = await user("bench.m2@bench.local");
  const A = await hh("Bench household A", aAdmin); const B = await hh("Bench household B (noise)", bAdmin);
  await sql`insert into public.household_members (household_id, user_id, role) values (${A}, ${m1}, 'member'), (${A}, ${m2}, 'member')`;
  const devA = await dev(A, "physical", 31); const devB = await dev(B, "physical", 31);
  // A: one reading every RATE s for 30 days (10 s: 259,200; 2.5 s: 1,036,800, minus gaps); 1 in 400 with an invalid MQ-6
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, temperature_celsius, humidity_percent, dht22_valid)
    select ${A}, ${devA}, 'bench', g, now() - interval '30 days' + g * make_interval(secs => ${RATE}), 230 + (g % 60), 760 + (g % 40), g % 400 <> 0, true, 24 + (g % 80) / 10.0, 50 + (g % 30), true
    from generate_series(0, ${30 * PER_DAY - 1}::int) g where (g / ${PER_DAY}) % 7 <> 3 or g % ${PER_DAY} < ${Math.round(PER_DAY * 0.81)}`;     // a ~4.5 h gap once a week
  // B: 150,000 readings of another household (selectivity and isolation)
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid)
    select ${B}, ${devB}, 'bench', g, now() - interval '30 days' + g * interval '17 seconds', 240, 770, true, true from generate_series(0, 149999) g`;
  // practice: virtual device with 20 sessions × 1,000 readings
  const vA = await dev(A, "virtual", 31);
  for (let s = 0; s < 20; s++) {
    const [ss] = await sql`insert into public.simulation_sessions (household_id, device_id, mode, scenario, created_by, status) values (${A}, ${vA}, 'practice', 'normal_ambient', ${aAdmin}, 'completed') returning id`;
    await sql`insert into public.simulation_readings (session_id, device_id, step, sampled_at, mq6_adc, mq2_adc, data_source)
      select ${ss!.id}, ${vA}, g, now() - ${s + " days"}::interval + g * interval '2.5 seconds', 300, 800, 'SIMULATED' from generate_series(1, 1000) g`;
  }
  // 240 real alerts (resolved) with acknowledgements and notification logs; 60 commands; 5,000 audit rows
  await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
    select ${A}, ${devA}, (array['POSSIBLE_LEAK','SENSOR_FAULT','DEVICE_OFFLINE'])[1 + g % 3]::text::public.alert_type,
      (array['critical','warning','warning'])[1 + g % 3]::text::public.alert_severity, false, 'resolved',
      now() - interval '30 days' + g * interval '3 hours', now() - interval '30 days' + g * interval '3 hours' + interval '7 minutes'
    from generate_series(0, 239) g`;
  await sql`insert into public.alert_acknowledgements (alert_id, user_id, acknowledged_at) select id, ${m1}, started_at + interval '75 seconds' from public.alert_events where household_id = ${A}`;
  await sql`insert into public.notification_logs (household_id, user_id, alert_id, channel, status, detail)
    select ${A}, u, a.id, 'push', 'skipped', 'push not configured' from public.alert_events a, unnest(array[${aAdmin}::uuid, ${m1}::uuid, ${m2}::uuid]) u where a.household_id = ${A}`;
  await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome, created_at)
    select ${aAdmin}, 'user', ${A}, (array['invitation.create','device.rename','member.remove','household.rename'])[1 + g % 4], 'ok', now() - g * interval '9 minutes'
    from generate_series(1, 5000) g`;
  await sql`analyze`;
  const counts = (await sql`select (select count(*) from public.sensor_readings)::int sr, (select count(*) from public.simulation_readings)::int sim,
    (select count(*) from public.alert_events)::int al, (select count(*) from public.audit_logs)::int au`)[0]!;
  await sql.end();
  return { A, aAdmin, counts };
}

const ms = (t: bigint) => Number(t) / 1e6;
async function timeIt(label: string, fn: () => Promise<unknown>, runs = 7) {
  await fn(); await fn();                                    // warm-up
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) { const t = process.hrtime.bigint(); await fn(); xs.push(ms(process.hrtime.bigint() - t)); }
  xs.sort((a, b) => a - b);
  console.log(`${label.padEnd(44)} median ${xs[Math.floor(runs / 2)]!.toFixed(1).padStart(7)} ms   max ${xs.at(-1)!.toFixed(1).padStart(7)} ms`);
}

async function main() {
  console.log(`reading interval for household A: ${RATE} s`);
  console.log(`host: ${os.cpus()[0]?.model} × ${os.cpus().length}, ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB, ${os.platform()} ${os.release()}, node ${process.version}`);
  const t0 = Date.now();
  const { A, aAdmin, counts } = await setup();
  console.log(`seeded in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${JSON.stringify(counts)}`);
  process.env.DATABASE_URL = benchUrl.toString();
  const { householdAnalytics, householdActivity } = await import("../src/lib/server/analytics/service");
  const { buildExport } = await import("../src/lib/server/analytics/exports");
  const { parseRange } = await import("../src/lib/domain/analytics");
  const { db } = await import("../src/lib/server/db");
  const pg = (await db()`select version()`)[0]!.version as string;
  console.log(pg.split(",")[0]);
  const u = { id: aAdmin, membership: { householdId: A, householdName: "A", role: "admin" } } as never;
  const r = (x: string) => { const p = parseRange({ range: x }); if (!p.ok) throw new Error(x); return p.value; };
  if (!args.has("--plans-only")) {
  for (const x of ["24h", "7d", "30d"]) await timeIt(`householdAnalytics ${x} (physical)`, () => householdAnalytics(u, r(x), "physical"));
  await timeIt("householdAnalytics 30d (practice)", () => householdAnalytics(u, r("30d"), "practice"));
  await timeIt("activity first page", () => householdActivity(u, "all", null));
  await timeIt("activity 'security' filter", () => householdActivity(u, "security", null));
  await timeIt("export readings 24h", () => buildExport(u, "readings", r("24h")), 3);
  const tooBig = await buildExport(u, "readings", r("7d")).then(() => "accepted", (e: { code?: string }) => e.code);
  console.log(`export readings 7d (cap 50k rows): ${tooBig}`);
  await timeIt("export alerts 30d", () => buildExport(u, "alerts", r("30d")), 3);
  const sum = await householdAnalytics(u, r("30d"), "physical");   // also validates the payload
  console.log(`30d check: readings=${sum.sensor.summary?.readings} buckets=${sum.sensor.buckets.length} monitored=${(sum.coverage as { monitoredPct: number }).monitoredPct}% interruptions=${(sum.coverage as { interruptions: number }).interruptions} alerts=${sum.alerts.total}`);
  }

  if (args.has("--profile")) {
    const repo = await import("../src/lib/server/analytics/repository");
    const { asUser } = await import("../src/lib/server/db");
    const { evidenceWindowMs } = await import("../src/lib/domain/analytics");
    const range = r("30d");
    const devs = await asUser(aAdmin, (tx) => repo.activeDevices(tx, A));
    const phys = devs.find((d) => d.kind === "physical")!;
    const G = evidenceWindowMs("physical", phys.sampleIntervalMs);
    const lo = new Date(Math.max(range.from.getTime(), phys.pairedAt!.getTime())); const hi = range.to;
    const parts: [string, () => Promise<unknown>][] = [
      ["sensorSeries (buckets + summary)", () => asUser(aAdmin, (tx) => repo.sensorSeries(tx, A, phys, range))],
      ["coverage (totals, gaps, per day)", () => asUser(aAdmin, (tx) => repo.coverage(tx, A, phys.id, lo, hi, G))],
      ["alertsInRange", () => asUser(aAdmin, (tx) => repo.alertsInRange(tx, A, range))],
      ["notificationOutcomes", () => asUser(aAdmin, (tx) => repo.notificationOutcomes(tx, A, range))],
      ["commandsInRange", () => asUser(aAdmin, (tx) => repo.commandsInRange(tx, A, range, false))],
    ];
    for (const [n, f] of parts) await timeIt(`  30d ${n}`, f, 3);
  }
  if (args.has("--plans")) {
    const sql = postgres(benchUrl.toString(), { onnotice: () => {}, max: 1 });
    const plan = async (label: string, q: string, workMem?: string) => {
      const rows = await sql.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: aAdmin, role: "authenticated" })}, true)`;
        await tx.unsafe("set local role authenticated");
        if (workMem) await tx`select set_config('work_mem', ${workMem}, true)`;   // as repository.coverage() does
        return tx.unsafe(`explain (analyze, buffers, costs off, summary on) ${q}`);
      });
      console.log(`\n--- ${label}\n${rows.map((x) => x["QUERY PLAN"]).join("\n")}`);
    };
    const [d] = await sql`select id from public.devices where household_id = ${A} and kind = 'physical'`;
    const [v] = await sql`select id from public.devices where household_id = ${A} and kind = 'virtual'`;
    await plan("sensor buckets 30d (1 day)", `select date_bin('1 day', sampled_at, '2000-01-01 00:00:00+05:30'), count(*), max(mq6_adc) filter (where mq6_valid)
      from public.sensor_readings where device_id = '${d!.id}' and household_id = '${A}' and sampled_at >= now() - interval '30 days' and sampled_at < now() group by 1`);
    await plan("coverage 30d (lead window)", `with r as (select sampled_at t, (mq6_valid and mq2_valid) ok, lead(sampled_at) over (order by sampled_at, id) nxt
      from public.sensor_readings where device_id = '${d!.id}' and household_id = '${A}' and sampled_at >= now() - interval '30 days' - interval '90 seconds' and sampled_at < now())
      select sum(extract(epoch from least(coalesce(nxt, 'infinity'), t + interval '90 seconds') - t)) from r`);
    const lo = (Date.now() - 30 * 86_400_000) / 1000, hi = Date.now() / 1000;
    await plan("coverage 30d (production query shape: one window, one GROUP BY day)", `
      with r as (
        select date_part('epoch', sampled_at) t, (mq6_valid and mq2_valid) ok, date_part('epoch', lead(sampled_at) over (order by sampled_at, id)) nxt
        from public.sensor_readings where device_id = '${d!.id}' and household_id = '${A}' and sampled_at >= to_timestamp(${lo - 90}) and sampled_at < to_timestamp(${hi})
      ), w as (
        select t, ok, s, e, floor((s + 19800) / 86400) idx, (floor((s + 19800) / 86400) + 1) * 86400 - 19800 b,
          greatest(t + 90, ${lo}::float8) gs, least(coalesce(nxt, ${hi}::float8), ${hi}::float8) ge
        from (select t, ok, nxt, greatest(t, ${lo}::float8) s, least(coalesce(nxt, 'Infinity'::float8), t + 90, ${hi}::float8) e from r) z
      )
      select idx, count(*), min(t), sum(greatest(least(e, b) - s, 0)), sum(greatest(least(e, b) - s, 0)) filter (where ok),
        sum(greatest(e - b, 0)), array_agg(gs) filter (where ge - gs >= 1), array_agg(ge) filter (where ge - gs >= 1)
      from w group by idx`, "64MB");
    await plan("practice buckets 30d", `select date_bin('1 day', sampled_at, '2000-01-01 00:00:00+05:30'), count(*), max(mq6_adc)
      from public.simulation_readings where device_id = '${v!.id}' and sampled_at >= now() - interval '30 days' group by 1`);
    // index justification: the same practice query without the Phase 3 index
    await sql.unsafe("drop index if exists public.simulation_readings_device_time");
    await sql`analyze public.simulation_readings`;
    await plan("practice buckets 30d WITHOUT simulation_readings_device_time", `select date_bin('1 day', sampled_at, '2000-01-01 00:00:00+05:30'), count(*), max(mq6_adc)
      from public.simulation_readings where device_id = '${v!.id}' and sampled_at >= now() - interval '30 days' group by 1`);
    await plan("practice latest reading WITHOUT the index", `select sampled_at from public.simulation_readings where device_id = '${v!.id}' and mq6_valid and mq2_valid order by sampled_at desc limit 1`);
    await sql.unsafe("create index simulation_readings_device_time on public.simulation_readings (device_id, sampled_at)");
    await sql`analyze public.simulation_readings`;
    await plan("practice latest reading WITH the index", `select sampled_at from public.simulation_readings where device_id = '${v!.id}' and mq6_valid and mq2_valid order by sampled_at desc limit 1`);
    await plan("alerts 30d with first acknowledgement", `select a.id, (select min(k.acknowledged_at) from public.alert_acknowledgements k where k.alert_id = a.id)
      from public.alert_events a where a.household_id = '${A}' and a.started_at >= now() - interval '30 days' order by a.started_at desc limit 1000`);
    await plan("activity page", `select a.id from public.audit_logs a where a.household_id = '${A}' and a.action not like 'auth.%' order by a.created_at desc, a.id desc limit 31`);
    await sql.end();
  }
  await db().end();
  if (!args.has("--keep")) {
    const admin = postgres(adminUrl.toString(), { onnotice: () => {}, max: 1 });
    await admin.unsafe(`drop database if exists ${BENCH} with (force)`);
    await admin.end();
    console.log(`dropped ${BENCH}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
