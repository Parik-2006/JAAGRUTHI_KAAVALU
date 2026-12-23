import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { migrate } from "../../scripts/migrate";
import { TEST_URL } from "../helpers/db";

/* Phase 1.1 -> Phase 2 upgrade on a throwaway database (jk_upgrade, derived from
 * TEST_DATABASE_URL; created if missing, reset by this test). Never touches jk_dev. */
const d = TEST_URL ? describe : describe.skip;
const UP = TEST_URL ? (() => { const u = new URL(TEST_URL); u.pathname = "/jk_upgrade"; return u.toString(); })() : "";
let sql: postgres.Sql | null = null;
const ALL = fs.readdirSync(path.join(process.cwd(), "supabase/migrations")).filter((f) => f.endsWith(".sql")).length;
afterAll(async () => { await sql?.end(); });

d("migration upgrade", () => {
  it("applies Phase 2 on top of a Phase 1.1 database without losing or invalidating data", async () => {
    const admin = postgres(Object.assign(new URL(TEST_URL!), { pathname: "/postgres" }).toString(), { onnotice: () => {}, max: 1 });
    if (!(await admin`select 1 from pg_database where datname = 'jk_upgrade'`).length) await admin.unsafe("create database jk_upgrade");
    await admin.end();
    if (!UP.endsWith("/jk_upgrade")) throw new Error("guard: upgrade test must use jk_upgrade");

    await migrate(UP, true, () => {}, "20261129000005_simulation_heartbeat.sql");    // Phase 1.1 schema
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    expect((await sql`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(5);
    // Legacy data: admin + 3 members (the old "4 accounts" maximum), a pending invitation,
    // a virtual device and an alert.
    const users: string[] = [];
    for (let i = 0; i < 5; i++) users.push((await sql`insert into auth.users (email, email_confirmed_at) values (${`up${i}.${Date.now()}@test.local`}, now()) returning id`)[0]!.id);
    const [h] = await sql`insert into public.households (name, created_by) values ('Legacy home', ${users[0]!}) returning id`;
    await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${users[0]!}, 'admin')`;
    for (const u of users.slice(1, 4)) await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${u}, 'member')`;
    await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
      values (${h!.id}, 'pending@test.local', ${"a".repeat(64)}, ${users[0]!}, now() + interval '1 day')`;
    const [dev] = await sql`insert into public.devices (serial, household_id, kind, state) values ('JK-VUPGRADE1', ${h!.id}, 'virtual', 'active') returning id`;
    await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${h!.id}, ${dev!.id}, 'POSSIBLE_LEAK', 'critical', true)`;
    const before = await sql`select (select count(*)::int from public.household_members) m, (select count(*)::int from public.household_invitations) i,
      (select count(*)::int from public.devices) d, (select count(*)::int from public.alert_events) a, (select count(*)::int from public.audit_logs) l`;

    await sql.end(); sql = null;
    await migrate(UP, false, () => {});                                              // the non-destructive upgrade (db:migrate)
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    expect((await sql`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(ALL);
    const after = await sql`select (select count(*)::int from public.household_members) m, (select count(*)::int from public.household_invitations) i,
      (select count(*)::int from public.devices) d, (select count(*)::int from public.alert_events) a, (select count(*)::int from public.audit_logs) l`;
    expect(after).toEqual(before);                                                    // nothing lost
    const seats = await sql`select role, occupies_seat from public.household_members where household_id = ${h!.id} order by role, user_id`;
    expect(seats.map((r) => `${r.role}:${r.occupies_seat}`)).toEqual(["admin:false", "member:true", "member:true", "member:true"]);
    // The upgraded household is exactly full under the new rules and keeps enforcing them.
    expect(await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${users[4]!}, 'member')`.then(() => "OK", (e) => e.message)).toBe("HOUSEHOLD_FULL");
    // Re-running the migration command is a no-op.
    await sql.end(); sql = null;
    await migrate(UP, false, () => {});
    sql = postgres(UP, { onnotice: () => {}, max: 1 });
    expect((await sql`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(ALL);
  });

  it("applies Phase 3 on top of a Phase 2 database with readings, alerts, commands and acknowledgements intact", async () => {
    await migrate(UP, true, () => {}, "20261129000006_phase2_household_security.sql");   // Phase 2 schema
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    const [u] = await sql`insert into auth.users (email, email_confirmed_at) values (${`p2.${Date.now()}@test.local`}, now()) returning id`;
    const [h] = await sql`insert into public.households (name, created_by) values ('Phase 2 home', ${u!.id}) returning id`;
    await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${u!.id}, 'admin')`;
    const [d] = await sql`insert into public.devices (serial, household_id, kind, state, paired_at) values ('JK-P2UPGRADE', ${h!.id}, 'physical', 'active', now() - interval '1 day') returning id`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      select ${h!.id}, ${d!.id}, 'b1', g, now() - make_interval(secs => g * 10), 240, 770 from generate_series(1, 50) g`;
    const [a] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${h!.id}, ${d!.id}, 'POSSIBLE_LEAK', 'critical', false) returning id`;
    await sql`insert into public.alert_acknowledgements (alert_id, user_id) values (${a!.id}, ${u!.id})`;
    await sql`insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, expires_at) values (${h!.id}, ${d!.id}, false, 'p2-upgrade-1', now() + interval '1 minute')`;
    const count = async () => (await sql!`select (select count(*)::int from public.sensor_readings) r, (select count(*)::int from public.alert_events) a,
      (select count(*)::int from public.alert_acknowledgements) k, (select count(*)::int from public.device_commands) c, (select count(*)::int from public.audit_logs) l`)[0];
    const before = await count();
    await sql.end(); sql = null;
    await migrate(UP, false, () => {});
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    expect((await sql`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(ALL);
    expect(await count()).toEqual(before);
    // the new readiness function exists, is administrator-only and not executable by anon
    expect((await sql`select has_function_privilege('anon', 'public.household_notification_readiness(uuid)', 'execute') as x`)[0]!.x).toBe(false);
  });

  it("Phase 4 adoption path: a 0005 database with telemetry (the real jk_dev state) upgrades to the latest schema, history is not trusted until backfilled, and the restricted roles work", async () => {
    await migrate(UP, true, () => {}, "20261129000005_simulation_heartbeat.sql");
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    const [u] = await sql`insert into auth.users (email, email_confirmed_at) values (${`p4.${Date.now()}@test.local`}, now()) returning id`;
    const [h] = await sql`insert into public.households (name, created_by) values ('Phase 1.1 home', ${u!.id}) returning id`;
    await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${u!.id}, 'admin')`;
    const [d] = await sql`insert into public.devices (serial, household_id, kind, state, paired_at) values ('JK-P4UPGRADE', ${h!.id}, 'physical', 'active', now() - interval '3 days') returning id`;
    await sql`insert into public.device_status (device_id, household_id, sample_interval_ms) values (${d!.id}, ${h!.id}, 2500)`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      select ${h!.id}, ${d!.id}, 'b1', g, now() - interval '2 days' + make_interval(secs => g * 10), 240, 770 from generate_series(1, 2000) g`;
    await sql`insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, expires_at) values (${h!.id}, ${d!.id}, false, 'p4-upgrade-1', now() + interval '1 minute')`;
    const count = async () => (await sql!`select (select count(*)::int from public.sensor_readings) r, (select count(*)::int from public.household_members) m,
      (select count(*)::int from public.devices) d, (select count(*)::int from public.device_commands) c`)[0];
    const before = await count();
    await sql.end(); sql = null;
    await migrate(UP, false, () => {});
    sql = postgres(UP, { onnotice: () => {}, max: 2 });
    expect((await sql`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(ALL);
    expect(await count()).toEqual(before);
    // existing history predates the trigger: nothing is marked and none of it is trusted as "rolled up"
    const [st] = await sql`select backfill_enqueued_from = backfill_boundary as pending, (select count(*)::int from public.sensor_hourly_dirty) marks from public.rollup_state`;
    expect(st).toEqual({ pending: true, marks: 0 });
    // the backfill enqueues and the worker summarises everything (as jk_maintenance)
    const asMaint = <T,>(q: (tx: postgres.TransactionSql) => Promise<T>) => sql!.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return q(tx); });
    const [w] = await asMaint((tx) => tx`select * from public.rollup_backfill_enqueue(interval '31 days', false)`);
    expect(w!.done).toBe(true);
    await asMaint((tx) => tx`select * from public.rollup_process_batch(5000)`);
    const [sum] = await sql`select coalesce(sum(readings), 0)::int n from public.sensor_hourly where device_id = ${d!.id}`;
    expect(sum!.n).toBe(2000);
    // ingestion as jk_service still works on the upgraded schema and marks its hour
    await sql.begin(async (tx) => {
      await tx.unsafe("set local role jk_service");
      await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc) values (${h!.id}, ${d!.id}, 'b2', 1, now(), 241, 771)`;
    });
    expect((await sql`select count(*)::int n from public.sensor_hourly_dirty where device_id = ${d!.id}`)[0]!.n).toBe(1);
  });
});