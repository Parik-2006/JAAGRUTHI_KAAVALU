/* Phase 4.5: per-household backup/restore (pg_dump / pg_restore as the household's non-superuser owner)
 * and the legacy migration utility, on throwaway databases only (jk45_control_test, jk45_legacy_test and
 * jk_tt_ / jk_tr_ test household databases). Never jk_dev. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { TEST_URL, harness, urlFor } from "./harness";
import { closeFixtures, cpAdmin, credentials, h, provisionCtx, provisioned, tryConnect } from "./fixtures";
import { backupTenant, replaceFromBackup, superuserOwnedObjects, verifyBackup } from "../../src/lib/server/tenancy/backup";
import { legacyMigrate } from "../../src/lib/server/tenancy/legacy";
import { dropTestTenants } from "../../src/lib/server/tenancy/cleanup";
import { expectedTenantVersion } from "../../src/lib/server/tenancy/tenant-migrations";
import { migrate } from "../../scripts/migrate";
import { ident } from "../../src/lib/server/tenancy/naming";
import type { ProvisionCtx } from "../../src/lib/server/tenancy/provision";

const d = TEST_URL && harness ? describe : describe.skip;
const LEGACY_DB = "jk45_legacy_test";

/** A provisioner connection to a household database, acting as its owner role (test inspection only). */
async function asTenantOwner<T>(db: string, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  const c = postgres(urlFor(h.admin, db, h.provisioner.login, h.provisioner.password), { max: 1, onnotice: () => {} });
  try { return await c.begin(async (tx) => { await tx.unsafe(`set local role ${ident(`${db}_o`)}`); return fn(tx); }) as T; }
  finally { await c.end({ timeout: 2 }); }
}

d("per-household backup and restore", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk45-backup-"));
  afterAll(async () => { fs.rmSync(dir, { recursive: true, force: true }); await closeFixtures(); });

  it("backs up as the owner role, verifies in a scratch database, rejects tampering, and replaces one household", async () => {
    const x = await provisioned("bk");
    await asTenantOwner(x.db, async (tx) => {
      await tx`insert into public.devices (id, serial, household_id, kind, state, name, assignment_generation)
        values (gen_random_uuid(), 'JK-BK0001', ${x.hid}, 'physical', 'active', 'Kitchen', 1)`;
      await tx`insert into public.audit_logs (actor_type, household_id, action) values ('system', ${x.hid}, 'test.before_backup')`;
    });
    const m = await backupTenant(provisionCtx(), x.hid, dir);
    expect(m.database).toBe(x.db);
    expect(m.schemaVersion).toBe(expectedTenantVersion());
    expect(m.rowCounts.devices).toBe(1);
    expect(m.rowCounts.audit_logs).toBe(1);
    const manifestText = fs.readFileSync(path.join(dir, `${m.archive}.manifest.json`), "utf8");
    const creds = await credentials(x.hid);
    for (const secret of [creds.runtime.password, creds.maintenance.password, h.provisioner.password]) expect(manifestText).not.toContain(secret);
    const archive = path.join(dir, m.archive);

    // verify: restored into jk_tr_..., same identity and counts, nothing owned by a superuser, scratch dropped
    const v = await verifyBackup(provisionCtx(), archive);
    expect(v).toMatchObject({ identityOk: true, countsMatch: true, superuserOwned: 0, schemaVersion: expectedTenantVersion() });
    expect(v.database).toMatch(/^jk_tr_[0-9a-f]{16}_[0-9a-f]{6}$/);
    const [left] = await cpAdmin()`select count(*)::int n from pg_database where datname = ${v.database}`;
    expect(left!.n).toBe(0);

    // tampered archive: refused before anything is restored
    const bad = path.join(dir, "tampered.dump");
    fs.writeFileSync(bad, Buffer.concat([fs.readFileSync(archive), Buffer.from([0])]));
    fs.copyFileSync(`${archive}.manifest.json`, `${bad}.manifest.json`);
    await expect(verifyBackup(provisionCtx(), bad)).rejects.toThrow("BACKUP_CHECKSUM_MISMATCH");

    // replace: needs the exact database name; restores the backed-up state; live credentials keep working
    await asTenantOwner(x.db, (tx) => tx`insert into public.audit_logs (actor_type, household_id, action) values ('system', ${x.hid}, 'test.after_backup')`);
    await expect(replaceFromBackup(provisionCtx(), archive, "jk_dev")).rejects.toThrow("RESTORE_CONFIRMATION_REQUIRED");
    // database-level state that pg_dump -Fc does not carry (ACL, connection limit, ALTER DATABASE ... SET)
    const dbState = async () => (await cpAdmin()`select d.datacl::text acl, d.datconnlimit, pg_get_userbyid(d.datdba) owner, d.datallowconn,
        (select array_agg(x order by x) from pg_db_role_setting s, unnest(s.setconfig) x where s.setdatabase = d.oid and s.setrole = 0)::text settings
      from pg_database d where d.datname = ${x.db}`)[0];
    const stateBefore = await dbState();
    await replaceFromBackup(provisionCtx(), archive, x.db);
    const stateAfter = await dbState();
    // the same grants in the same ACL (grant order may differ), same owner, limit, settings
    const norm = (st: typeof stateBefore) => ({ ...st, acl: String(st!.acl).replace(/[{}]/g, "").split(",").sort() });
    expect(norm(stateAfter)).toEqual(norm(stateBefore));
    const after = await asTenantOwner(x.db, (tx) => tx`select action from public.audit_logs order by id`);
    expect(after.map((r) => r.action)).toEqual(["test.before_backup"]);
    const [reg] = await cpAdmin()`select status from public.tenant_databases where household_id = ${x.hid}`;
    expect(reg!.status).toBe("ready");
    expect(await tryConnect(x.db, creds.runtime.login, creds.runtime.password)).toBe("OK");
    expect(await tryConnect(x.db, "jk_app_t45", "x")).not.toBe("OK");
    const live = postgres(urlFor(h.admin, x.db), { max: 1, onnotice: () => {} });
    try {
      expect(await superuserOwnedObjects(live)).toHaveLength(0);
      const [pub] = await live`select has_database_privilege('public', current_database(), 'CONNECT') c`;
      expect(pub!.c).toBe(false);
    } finally { await live.end(); }
  }, 240_000);
});

d("legacy migration (throwaway shared-mode database)", () => {
  let admin: postgres.Sql;
  let prov: postgres.Sql;
  let ctx: ProvisionCtx;
  const legacyAdmin = TEST_URL ? urlFor(TEST_URL, LEGACY_DB) : "";
  const ids: { A: string; B: string; D1: string; D2: string } = { A: "", B: "", D1: "", D2: "" };
  const run = (step: Parameters<typeof legacyMigrate>[0], extra: { household?: string; confirm?: string } = {}) =>
    legacyMigrate(step, { source: legacyAdmin, prov: ctx, ...extra });

  beforeAll(async () => {
    const root = postgres(TEST_URL!, { max: 1, onnotice: () => {} });
    try {
      const [exists] = await root`select 1 from pg_database where datname = ${LEGACY_DB}`;
      if (exists) await dropTestTenants(TEST_URL!, LEGACY_DB);
      await root.unsafe(`drop database if exists ${LEGACY_DB} with (force)`);
      await root.unsafe(`create database ${LEGACY_DB}`);
    } finally { await root.end(); }
    await migrate(legacyAdmin, true, () => {});
    admin = postgres(legacyAdmin, { max: 2, onnotice: () => {} });
    await admin`update public.tenancy_settings set mode = 'shared', name_prefix = 'jk_tt'`;
    // two households in SHARED mode with history: device D1 was used by A, then moved to B
    const user = async (tag: string) => (await admin`insert into auth.users (email, email_confirmed_at) values (${`${tag}.${Date.now()}@t45.local`}, now()) returning id`)[0]!.id as string;
    const household = async (uid: string, name: string) => (await admin.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      return tx`select public.create_household(${name}) id`;
    }))[0]!.id as string;
    ids.A = await household(await user("la"), "Legacy A");
    ids.B = await household(await user("lb"), "Legacy B");
    ids.D1 = (await admin`insert into public.devices (serial, household_id, kind, state, paired_at) values ('JK-LG0001', ${ids.A}, 'physical', 'active', now() - interval '3 days') returning id`)[0]!.id as string;
    for (let i = 1; i <= 3; i++) {
      await admin`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
        values (${ids.A}, ${ids.D1}, 'boot-a', ${i}, now() - make_interval(hours => 50 - ${i}), ${400 + i}, ${300 + i})`;
    }
    await admin`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
      values (${ids.A}, ${ids.D1}, 'POSSIBLE_LEAK', 'critical', false, 'resolved', now() - interval '49 hours', now() - interval '48 hours')`;
    await admin`insert into public.notification_logs (household_id, channel, status) values (${ids.A}, 'in_app', 'sent')`;
    await admin`update public.devices set household_id = ${ids.B}, paired_at = now() - interval '1 day' where id = ${ids.D1}`;
    await admin`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      values (${ids.B}, ${ids.D1}, 'boot-b', 1, now() - interval '2 hours', 410, 310)`;
    ids.D2 = (await admin`insert into public.devices (serial, household_id, kind, state) values ('JK-LG0002', null, 'physical', 'unpaired') returning id`)[0]!.id as string;
    prov = postgres(urlFor(TEST_URL!, LEGACY_DB, h.provisioner.login, h.provisioner.password), { max: 2, onnotice: () => {} });
    ctx = { control: prov, provisionerLogin: h.provisioner.login, provisionerPassword: h.provisioner.password, server: h.server,
            env: { ...process.env, TENANT_SECRET_KEYS: h.secretKeys } };
  }, 240_000);

  afterAll(async () => {
    await prov?.end({ timeout: 2 });
    await admin?.end({ timeout: 2 });
    if (TEST_URL) {
      await dropTestTenants(TEST_URL, LEGACY_DB);
      const root = postgres(TEST_URL, { max: 1, onnotice: () => {} });
      try { await root.unsafe(`drop database if exists ${LEGACY_DB} with (force)`); } finally { await root.end(); }
    }
  }, 180_000);

  it("discover -> plan -> provision -> copy -> validate -> cutover -> rollback", async () => {
    const disc = await run("discover") as { households: { household: string; rows: Record<string, number> }[]; devicesWithoutHousehold: number };
    expect(disc.households).toHaveLength(2);
    expect(disc.households.find((x) => x.household === ids.A)!.rows).toMatchObject({ sensor_readings: 3, alert_events: 1, notification_logs: 1, devices: 0 });
    expect(disc.devicesWithoutHousehold).toBe(1);
    const plan = await run("plan") as { blockers: string[]; items: { target: string; registry: string }[] };
    expect(plan.blockers).toEqual([]);
    expect(plan.items.every((i) => /^jk_tt_[0-9a-f]{16}$/.test(i.target) && i.registry === "unregistered")).toBe(true);

    await expect(run("cutover")).rejects.toThrow("CUTOVER_CONFIRMATION_REQUIRED");
    await run("provision");
    const c1 = await run("copy") as { copied: { household: string; copied: boolean; rows: Record<string, number> }[] };
    expect(c1.copied.find((x) => x.household === ids.A)).toMatchObject({ copied: true, rows: { devices: 1, sensor_readings: 3, alert_events: 1 } });
    const c2 = await run("copy") as { copied: { copied: boolean }[] };
    expect(c2.copied.every((x) => !x.copied)).toBe(true);            // idempotent: never copied twice
    const v1 = await run("validate") as { ok: boolean; households: { tables: { table: string; match: boolean }[] }[] };
    expect(v1.households.flatMap((x) => x.tables.filter((t) => !t.match))).toEqual([]);
    expect(v1.ok).toBe(true);

    // a shared-mode write after the copy is detected; cutover refuses
    const [late] = await admin`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at)
      values (${ids.B}, ${ids.D1}, 'boot-b', 2, now()) returning id`;
    const v2 = await run("validate") as { ok: boolean; households: { household: string; ok: boolean }[] };
    expect(v2.ok).toBe(false);
    expect(v2.households.find((x) => !x.ok)!.household).toBe(ids.B);
    expect(await run("cutover", { confirm: LEGACY_DB })).toMatchObject({ cutover: false });
    await admin`delete from public.sensor_readings where id = ${late!.id}`;

    await expect(run("cutover", { confirm: LEGACY_DB, household: ids.A })).rejects.toThrow("LEGACY_CUTOVER_IS_GLOBAL");
    expect(await run("cutover", { confirm: LEGACY_DB })).toMatchObject({ cutover: true, households: 2 });
    expect((await admin`select mode from public.tenancy_settings`)[0]!.mode).toBe("database");
    await expect(run("copy")).rejects.toThrow("LEGACY_ALREADY_CUT_OVER");

    // device history: D1 is released history in A's database and the active device in B's
    const [ra, rb] = await admin`select household_id::text h, database_name db from public.tenant_databases where household_id in (${ids.A}, ${ids.B})
      order by household_id = ${ids.A} desc`;
    const inA = await asTenantOwner(ra!.db as string, (tx) => tx`select d.household_id, d.state, (select count(*)::int from public.sensor_readings) readings,
      (select count(*)::int from public.sensor_readings where assignment_generation is null) no_gen from public.devices d where d.id = ${ids.D1}`);
    expect(inA[0]).toMatchObject({ household_id: null, state: "unpaired", readings: 3, no_gen: 0 });
    const inB = await asTenantOwner(rb!.db as string, (tx) => tx`select household_id::text h, state from public.devices where id = ${ids.D1}`);
    expect(inB[0]).toMatchObject({ h: ids.B, state: "active" });
    // the unpaired lab device stayed in the control plane only
    const lab = await asTenantOwner(rb!.db as string, (tx) => tx`select count(*)::int n from public.devices where id = ${ids.D2}`);
    expect(lab[0]!.n).toBe(0);

    await expect(run("rollback")).rejects.toThrow("ROLLBACK_CONFIRMATION_REQUIRED");
    const rb2 = await run("rollback", { confirm: LEGACY_DB }) as { rolledBack: boolean; warning: string };
    expect(rb2.rolledBack).toBe(true);
    expect(rb2.warning).toMatch(/NOT in the shared tables/);
    expect((await admin`select mode from public.tenancy_settings`)[0]!.mode).toBe("shared");
    // the shared rows were never touched, and household databases are kept
    expect((await admin`select count(*)::int n from public.sensor_readings where household_id = ${ids.A}`)[0]!.n).toBe(3);
    expect((await admin`select count(*)::int n from pg_database where datname = ${ra!.db as string}`)[0]!.n).toBe(1);
  }, 300_000);
});
