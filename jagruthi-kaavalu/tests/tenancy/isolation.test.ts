/* P4.5-02 / P4.5-20 / P4.5-24A: database-per-household isolation, verified with REAL PostgreSQL
 * connections (no mocked clients). Three household databases are provisioned by the real non-superuser
 * provisioner; every boundary is checked at CONNECT time, not by a failed SELECT after an unauthorised
 * connection succeeded. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTROL_DB, TEST_URL, harness, urlFor } from "./harness";
import { closeFixtures, cpAdmin, credentials, h, provisioned, tenantConn, tryConnect } from "./fixtures";

const d = TEST_URL && harness ? describe : describe.skip;
type T = Awaited<ReturnType<typeof provisioned>> & { cred: Awaited<ReturnType<typeof credentials>> };
let A: T, B: T, C: T;

d("household database isolation (proof of concept)", () => {
  beforeAll(async () => {
    for (const tag of ["a", "b", "c"]) {
      const p = await provisioned(`iso-${tag}`);
      const t = { ...p, cred: await credentials(p.hid) };
      if (tag === "a") A = t; else if (tag === "b") B = t; else C = t;
    }
  }, 120_000);
  afterAll(async () => { await closeFixtures(); });

  it("provisions three real, distinct PostgreSQL databases with distinct logins", async () => {
    const names = [A.db, B.db, C.db];
    expect(new Set(names).size).toBe(3);
    for (const n of names) expect(n).toMatch(/^jk_tt_[0-9a-f]{16}$/);
    const rows = await cpAdmin()`select datname, pg_get_userbyid(datdba) as owner, datacl::text as acl from pg_database where datname in ${cpAdmin()(names)}`;
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.owner).toBe(`${r.datname}_o`);                      // NOLOGIN, non-superuser owner
      expect(r.acl).not.toMatch(/(^|[{,])=[a-zA-Z]*c/);             // no PUBLIC CONNECT entry
    }
    expect(new Set([A.cred.runtime.login, B.cred.runtime.login, C.cred.runtime.login]).size).toBe(3);
  });

  it("tenant A connects to its own database and sees its own identity", async () => {
    const c = tenantConn(A.db, A.cred.runtime.login, A.cred.runtime.password);
    try {
      await c.unsafe("set role jk_tenant_service");
      const [i] = await c`select household_id::text as h from jk_tenant.identity`;
      expect(i!.h).toBe(A.hid);
    } finally { await c.end(); }
  });

  it("tenant A cannot connect to tenant B's or C's database, and B cannot connect to A's (CONNECT refused)", async () => {
    for (const [cred, db] of [[A.cred.runtime, B.db], [A.cred.runtime, C.db], [B.cred.runtime, A.db], [A.cred.maintenance, B.db], [C.cred.maintenance, A.db]] as const) {
      const r = await tryConnect(db, cred.login, cred.password);
      expect(r).toMatch(/^42501 permission denied for database/);
    }
  });

  it("tenant credentials cannot connect to the control plane or the shared test database", async () => {
    expect(await tryConnect(CONTROL_DB, A.cred.runtime.login, A.cred.runtime.password)).toMatch(/^42501/);
    expect(await tryConnect(CONTROL_DB, A.cred.maintenance.login, A.cred.maintenance.password)).toMatch(/^42501/);
    const testDb = new URL(TEST_URL!).pathname.slice(1);
    expect(await tryConnect(testDb, A.cred.runtime.login, A.cred.runtime.password)).toMatch(/^42501/);
  });

  it("a password for one household does not work for another household's login", async () => {
    expect(await tryConnect(B.db, B.cred.runtime.login, A.cred.runtime.password)).toMatch(/^28P01/);
  });

  it("tenant logins cannot create databases or roles, assume the owner, or bypass RLS", async () => {
    const c = tenantConn(A.db, A.cred.runtime.login, A.cred.runtime.password);
    try {
      const [r] = await c`select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit from pg_roles where rolname = current_user`;
      expect(r).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false, rolinherit: false });
      await expect(c.unsafe("create database jk_tt_should_not_exist")).rejects.toMatchObject({ code: "42501" });
      await expect(c.unsafe("create role jk_tt_should_not_exist")).rejects.toMatchObject({ code: "42501" });
      await expect(c.begin((tx) => tx.unsafe(`set local role "${A.db}_o"`))).rejects.toThrow(/permission denied to set role/);
      await expect(c.begin((tx) => tx.unsafe("set local role jk_tenant_maint"))).rejects.toThrow(/permission denied to set role/);
      await expect(c.unsafe(`alter database "${A.db}" owner to "${A.cred.runtime.login}"`)).rejects.toMatchObject({ code: "42501" });
      await expect(c.unsafe("create table public.x (a int)")).rejects.toMatchObject({ code: "42501" });
      await expect(c.unsafe("create temporary table x (a int)")).rejects.toMatchObject({ code: "42501" });   // no TEMP privilege
    } finally { await c.end(); }
  });

  it("the provisioner is not a superuser and cannot create superuser or BYPASSRLS roles", async () => {
    const p = tenantConn(CONTROL_DB, h.provisioner.login, h.provisioner.password);
    try {
      const [r] = await p`select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole from pg_roles where rolname = current_user`;
      expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcreatedb: true, rolcreaterole: true });
      await expect(p.unsafe("create role jk_tt_bad_super superuser")).rejects.toThrow(/permission denied/);
      await expect(p.unsafe("create role jk_tt_bad_bypass bypassrls")).rejects.toThrow(/permission denied/);
      // it cannot administer roles it did not create (e.g. the application login)
      await expect(p.unsafe("alter role jk_app_t45 superuser")).rejects.toThrow(/permission denied/);
    } finally { await p.end(); }
  });

  it("each household database holds only its own telemetry; queries never cross databases", async () => {
    for (const t of [A, B]) {
      const c = tenantConn(t.db, t.cred.runtime.login, t.cred.runtime.password);
      try {
        await c.begin(async (tx) => {
          await tx.unsafe("set local role jk_tenant_service");
          const dev = crypto.randomUUID();
          await tx`select jk_tenant.attach_device(${dev}::uuid, ${"JK-ISO" + t.db.slice(-4).toUpperCase()}, 'physical', 'Kitchen', 'fw', false, now(), 1)`;
          await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
            values (${t.hid}, ${dev}, 'b1', 1, now(), ${t === A ? 111 : 222}, 1)`;
        });
      } finally { await c.end(); }
    }
    for (const [t, expected] of [[A, 111], [B, 222]] as const) {
      const c = tenantConn(t.db, t.cred.runtime.login, t.cred.runtime.password);
      try {
        const rows = await c.begin(async (tx) => {
          await tx.unsafe("set local role jk_tenant_user");
          await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: t.admin, hid: t.hid, hrole: "admin" })}, true)`;
          return tx`select household_id::text as h, mq6_adc from public.sensor_readings`;
        });
        expect(rows.map((r) => r.mq6_adc)).toEqual([expected]);
        expect(rows.every((r) => r.h === t.hid)).toBe(true);
      } finally { await c.end(); }
    }
  });

  it("a household database rejects rows for another household even from its own service role (identity CHECK)", async () => {
    const c = tenantConn(A.db, A.cred.runtime.login, A.cred.runtime.password);
    try {
      await expect(c.begin(async (tx) => {
        await tx.unsafe("set local role jk_tenant_service");
        await tx`insert into public.audit_logs (actor_type, household_id, action) values ('system', ${B.hid}, 'x')`;
      })).rejects.toThrow(/violates check constraint|foreign key/);
    } finally { await c.end(); }
  });

  it("RLS: a claim for another household (or no claim) sees nothing in this database", async () => {
    const c = tenantConn(A.db, A.cred.runtime.login, A.cred.runtime.password);
    try {
      for (const claims of [{ sub: B.admin, hid: B.hid, hrole: "admin" }, {}, { hid: A.hid }]) {
        const n = await c.begin(async (tx) => {
          await tx.unsafe("set local role jk_tenant_user");
          await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
          return (await tx`select count(*)::int as n from public.sensor_readings`)[0]!.n as number;
        });
        expect(n).toBe(0);
      }
    } finally { await c.end(); }
  });

  it("a failed connection to tenant A does not prevent queries on tenant B", async () => {
    const bad = await tryConnect(A.db, A.cred.runtime.login, "wrong-password-xxxxxxxxxxxx");
    expect(bad).toMatch(/^28P01/);
    const c = tenantConn(B.db, B.cred.runtime.login, B.cred.runtime.password);
    try { expect((await c`select 1 as one`)[0]!.one).toBe(1); } finally { await c.end(); }
  });

  it("records (without connecting) whether databases outside this project still grant PUBLIC CONNECT", async () => {
    const rows = await cpAdmin()`select datname, has_database_privilege(${A.cred.runtime.login}, datname, 'CONNECT') as can
      from pg_database where datname in ('jk_dev', 'postgres', 'jk_upgrade') order by 1`;
    // Documented adoption blocker (docs/security/TEST_DATABASE_ISOLATION.md): these databases keep the
    // PostgreSQL default (PUBLIC CONNECT) until their owner revokes it; this project does not change them.
    for (const r of rows) expect(typeof r.can).toBe("boolean");
    console.info("[isolation] PUBLIC-connect exposure outside project-owned databases:", JSON.stringify(rows.map((r) => [r.datname, r.can])));
  });

  it("the control plane stores only encrypted credentials (no plaintext password in the registry)", async () => {
    const rows = await cpAdmin()`select ciphertext from public.tenant_credentials where household_id = ${A.hid}`;
    for (const r of rows) expect(Buffer.from(r.ciphertext).toString("utf8")).not.toContain(A.cred.runtime.password);
    const regText = JSON.stringify(await cpAdmin()`select * from public.tenant_databases where household_id = ${A.hid}`);
    expect(regText).not.toContain(A.cred.runtime.password);
    expect(urlFor(h.admin, A.db)).not.toContain(A.cred.runtime.password);
  });
});

d("least-privilege ownership and service privileges (P4.5-18/19)", () => {
  afterAll(async () => { await closeFixtures(); });

  it("no control-plane object is owned by a superuser; definer functions run as the non-superuser jk_owner", async () => {
    const { superuserOwned } = await import("../../src/lib/server/tenancy/ownership");
    expect(await superuserOwned(cpAdmin())).toEqual([]);
    const [o] = await cpAdmin()`select r.rolname, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolbypassrls, r.rolcanlogin
      from pg_proc p join pg_roles r on r.oid = p.proowner where p.oid = 'public.platform_overview()'::regprocedure`;
    expect(o).toMatchObject({ rolname: "jk_owner", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false, rolcanlogin: false });
    const [n] = await cpAdmin()`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
      where p.prosecdef and s.nspname in ('public', 'auth', 'jk_meta') and r.rolsuper`;
    expect(n!.n).toBe(0);
    const [f] = await cpAdmin()`select count(*)::int n from pg_class where relforcerowsecurity and relnamespace = 'public'::regnamespace`;
    expect(f!.n).toBe(0);
    // re-running is a no-op
    const { adoptOwnership } = await import("../../src/lib/server/tenancy/ownership");
    expect(await adoptOwnership(cpAdmin())).toBe(0);
  });

  it("in database mode jk_service cannot read or write the control plane's household-data tables", async () => {
    for (const t of ["sensor_readings", "alert_events", "device_commands", "notification_logs"]) {
      const [p] = await cpAdmin()`select has_table_privilege('jk_service', ${"public." + t}, 'SELECT') s, has_table_privilege('jk_service', ${"public." + t}, 'INSERT') i`;
      expect(p).toEqual({ s: false, i: false });
    }
    const [dv] = await cpAdmin()`select has_table_privilege('jk_service', 'public.devices', 'UPDATE') u`;
    expect(dv!.u).toBe(true);                                        // the device registry stays in the control plane
  });
});
