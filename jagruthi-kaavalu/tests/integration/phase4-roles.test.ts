import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { email, errCode, household, sql, TEST_URL, APP_TEST_URL, WORKER_TEST_URL, user } from "../helpers/db";

/* Phase 4 least-privilege roles (jk_test). The login roles are the throwaway jk_app_test and
 * jk_worker_test provisioned by the global setup with the same script and attributes as the
 * production jk_app and jk_worker. */
process.env.DATABASE_URL = APP_TEST_URL;
const d = TEST_URL ? describe : describe.skip;
let db: typeof import("@/lib/server/db");
let app: postgres.Sql, worker: postgres.Sql;
beforeAll(async () => {
  if (!TEST_URL) return;
  db = await import("@/lib/server/db");
  app = postgres(APP_TEST_URL!, { max: 1, onnotice: () => {} });
  worker = postgres(WORKER_TEST_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => { if (sql) await sql.end(); if (db) await db.db().end(); if (app) await app.end(); if (worker) await worker.end(); });

const attrs = async (role: string) => (await sql`select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit, rolcanlogin
  from pg_roles where rolname = ${role}`)[0];

d("restricted login and group roles", () => {
  it("no runtime or maintenance role is a superuser, bypasses RLS, or can create databases or roles", async () => {
    for (const r of ["jk_app_test", "jk_worker_test", "jk_service", "jk_maintenance", "authenticated", "anon"]) {
      expect(await attrs(r), r).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false });
    }
    // logins hold nothing themselves: they must SET ROLE inside a transaction
    expect(await attrs("jk_app_test")).toMatchObject({ rolinherit: false, rolcanlogin: true });
    expect(await attrs("jk_service")).toMatchObject({ rolcanlogin: false });
    const members = await sql`select g.rolname from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member where u.rolname = 'jk_app_test' order by 1`;
    expect(members.map((m) => m.rolname)).toEqual(["authenticated", "jk_service"]);
  });

  it("a bare query on the restricted login fails closed (no privileges outside asUser/asService)", async () => {
    expect(await errCode(app`select count(*) from public.households`)).toMatch(/permission denied/);
    expect(await errCode(app`select count(*) from local_auth.sessions`)).toMatch(/permission denied/);
    expect(await errCode(app.unsafe("create database jk_should_not_exist"))).toMatch(/permission denied/);
    expect(await errCode(app.unsafe("create role jk_should_not_exist"))).toMatch(/permission denied/);
  });

  it("asService runs as jk_service and asUser as authenticated; neither leaks into the pooled connection", async () => {
    const uid = await user(email("pool"));
    for (let i = 0; i < 5; i++) {
      expect(await db.asService(async (tx) => (await tx`select current_user::text u`)[0]!.u)).toBe("jk_service");
      expect(await db.asUser(uid, async (tx) => (await tx`select current_user::text u, auth.uid() id`)[0])).toEqual({ u: "authenticated", id: uid });
    }
    // the same pooled connections, outside any transaction: login role again, no claims left over
    for (let i = 0; i < 5; i++) {
      const [r] = await db.db()`select current_user::text u, coalesce(current_setting('request.jwt.claims', true), '') claims`;
      expect(r).toEqual({ u: "jk_app_test", claims: "" });
    }
    const id = await db.connectionIdentity();
    expect(id).toMatchObject({ login: "jk_app_test", superuser: false, bypassRls: false, createDb: false, createRole: false, inherit: false });
  });

  it("an asUser transaction that fails does not leave its identity on the connection", async () => {
    const uid = await user(email("pool-fail"));
    await expect(db.asUser(uid, async (tx) => { await tx`select 1/0`; })).rejects.toThrow();
    const [r] = await db.db()`select current_user::text u, coalesce(current_setting('request.jwt.claims', true), '') claims`;
    expect(r).toEqual({ u: "jk_app_test", claims: "" });
  });

  it("unauthorised role switching is rejected", async () => {
    expect(await errCode(app.begin((tx) => tx.unsafe("set local role postgres")))).toMatch(/permission denied/);
    expect(await errCode(app.begin((tx) => tx.unsafe("set local role jk_maintenance")))).toMatch(/permission denied/);
    expect(await errCode(app.begin((tx) => tx.unsafe("set local role service_role")))).toMatch(/permission denied/);
    expect(await errCode(worker.begin((tx) => tx.unsafe("set local role jk_service")))).toMatch(/permission denied/);
    expect(await errCode(worker.begin((tx) => tx.unsafe("set local role authenticated")))).toMatch(/permission denied/);
  });

  it("jk_service has explicit, narrow table access: audit is insert-only, secrets tables have no read path for users", async () => {
    const svc = (q: (tx: postgres.TransactionSql) => Promise<unknown>) => db.asService(q);
    expect(await errCode(svc((tx) => tx`select count(*) from public.audit_logs`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`update public.audit_logs set action = 'x' where false`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`delete from public.audit_logs where false`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`select count(*) from public.household_invitations`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`select count(*) from public.sensor_hourly`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`delete from public.sensor_readings where false`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`truncate public.rate_limits`))).toMatch(/permission denied/);
    expect(await errCode(svc((tx) => tx`alter table public.devices add column x int`))).toMatch(/must be owner|permission denied/);
    expect(await errCode(svc((tx) => tx`select public.purge_old_readings(30)`))).toMatch(/permission denied/);
    // and it can do what ingestion needs
    await svc(async (tx) => { await tx`insert into public.audit_logs (actor_type, action) values ('system', 'test.phase4_roles')`; });
  });

  it("jk_maintenance reads raw readings and writes rollups, but cannot read people, sessions, secrets or household names", async () => {
    const m = (q: (tx: postgres.TransactionSql) => Promise<unknown>) => worker.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return q(tx); });
    expect(await errCode(m((tx) => tx`select count(*) from public.profiles`))).toMatch(/permission denied/);
    expect(await errCode(m((tx) => tx`select name from public.households limit 1`))).toMatch(/permission denied/);
    expect(await errCode(m((tx) => tx`select secret_hash from public.device_credentials limit 1`))).toMatch(/permission denied/);
    expect(await errCode(m((tx) => tx`select count(*) from local_auth.sessions`))).toMatch(/permission denied/);
    expect(await errCode(m((tx) => tx`select count(*) from public.notification_subscriptions`))).toMatch(/permission denied/);
    expect(await errCode(m((tx) => tx`insert into public.sensor_readings (device_id, boot_id, sequence_number, sampled_at) values (gen_random_uuid(), 'x', 1, now())`))).toMatch(/permission denied/);
    expect(await m((tx) => tx`select count(*)::int n from public.sensor_hourly`)).toBeTruthy();
  });

  it("anonymous callers cannot execute any function in public, and every SECURITY DEFINER function pins pg_temp last", async () => {
    const exec = await sql`select p.oid::regprocedure::text f from pg_proc p where p.pronamespace = 'public'::regnamespace
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;
    expect(exec.map((r) => r.f)).toEqual([]);
    const definer = await sql`select p.proname, coalesce(array_to_string(p.proconfig, ','), '') cfg from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef`;
    expect(definer.length).toBeGreaterThan(30);
    for (const f of definer) expect(f.cfg, f.proname).toContain("search_path=public, pg_temp");
  });

  it("household members cannot reach maintenance functions or rollup internals", async () => {
    const A = await household(email("roles-hh"));
    const asA = (q: (tx: postgres.TransactionSql) => Promise<unknown>) => db.asUser(A.admin, q);
    expect(await errCode(asA((tx) => tx`select * from public.rollup_process_batch(10)`))).toMatch(/permission denied/);
    expect(await errCode(asA((tx) => tx`select * from public.purge_raw_telemetry(30, 10, true)`))).toMatch(/permission denied/);
    expect(await errCode(asA((tx) => tx`select public.rollup_reprocess(now() - interval '1 day', now(), null, false)`))).toMatch(/permission denied/);
    expect(await errCode(asA((tx) => tx`insert into public.sensor_hourly_dirty (device_id, household_id, hour_start) values (gen_random_uuid(), ${A.hid}, now())`))).toMatch(/permission denied/);
    expect(await errCode(asA((tx) => tx`select count(*) from public.maintenance_runs`))).toBe("OK");   // policy: system administrators only -> 0 rows
    expect((await asA((tx) => tx`select count(*)::int n from public.maintenance_runs`) as { n: number }[])[0]!.n).toBe(0);
    expect(await errCode(asA((tx) => tx`select public.purge_old_readings(30)`))).toBe("FORBIDDEN");
  });
});
