/* Phase 4.5 task P4.5-17: schema migrations across household databases, with a FAKE version 2 (never
 * shipped): applied per household as the household's owner role, idempotent, a failing migration rolls
 * back and leaves the household on its previous version, a rewritten historical migration is refused. */
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { TEST_URL, harness } from "./harness";
import { closeFixtures, cpAdmin, h, provisionCtx, provisioned } from "./fixtures";
import { connectAs, migrateTenant } from "../../src/lib/server/tenancy/provision";
import { applyTenantMigrations, expectedTenantVersion, tenantMigrations, tenantSchemaVersionAs, type TenantMigration } from "../../src/lib/server/tenancy/tenant-migrations";

const d = TEST_URL && harness ? describe : describe.skip;
const sha = (sql: string) => createHash("sha256").update(sql, "utf8").digest("hex");
// catalog lookups: the provisioner login itself (NOINHERIT, no role assumed) has no USAGE on the schema
const table = (s: postgres.Sql, name: string) => s`select pg_get_userbyid(c.relowner) o, r.rolsuper su from pg_class c
  join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner where n.nspname = 'public' and c.relname = ${name}`;
const fake = (version: number, sql: string): TenantMigration => ({ version, name: `${String(version).padStart(4, "0")}_test_only.sql`, sql, checksum: sha(sql) });

d("household schema migrations (multi-database)", () => {
  afterAll(async () => { await closeFixtures(); });

  it("applies a new version to each household separately, idempotently, owned by the household's owner role", async () => {
    const [a, b, c] = [await provisioned("mig-a"), await provisioned("mig-b"), await provisioned("mig-c")];
    const base = tenantMigrations();
    const v2 = fake(base.length + 1, "create table public.phase45_probe (id int primary key); comment on table public.phase45_probe is 'test only';");
    const conn = (db: string) => connectAs(provisionCtx(), db, h.provisioner.login, h.provisioner.password);
    for (const x of [a, b]) {
      const s = conn(x.db);
      try {
        expect(await applyTenantMigrations(s, `${x.db}_o`, { list: [...base, v2] })).toEqual([v2.version]);
        expect(await applyTenantMigrations(s, `${x.db}_o`, { list: [...base, v2] })).toEqual([]);            // idempotent
        expect(await tenantSchemaVersionAs(s, `${x.db}_o`)).toBe(v2.version);
        const [own] = await table(s, "phase45_probe");
        expect(own).toEqual({ o: `${x.db}_o`, su: false });
      } finally { await s.end(); }
    }
    // household C was not touched: still on the baseline
    const sc = conn(c.db);
    try {
      expect(await tenantSchemaVersionAs(sc, `${c.db}_o`)).toBe(base.length);
      expect(await table(sc, "phase45_probe")).toHaveLength(0);
    } finally { await sc.end(); }

    // a failing migration rolls back completely; the household stays on version 2
    const v3bad = fake(v2.version + 1, "create table public.phase45_partial (id int); select 1/0;");
    const sa = conn(a.db);
    try {
      await expect(applyTenantMigrations(sa, `${a.db}_o`, { list: [...base, v2, v3bad] })).rejects.toThrow(/division by zero/);
      expect(await tenantSchemaVersionAs(sa, `${a.db}_o`)).toBe(v2.version);
      expect(await table(sa, "phase45_partial")).toHaveLength(0);
      // a historical migration whose content changed is refused, nothing applied
      const v2edited = fake(v2.version, v2.sql + " -- edited");
      await expect(applyTenantMigrations(sa, `${a.db}_o`, { list: [...base, v2edited] })).rejects.toThrow(`TENANT_MIGRATION_CHECKSUM_MISMATCH:${v2.version}`);
    } finally { await sa.end(); }
  }, 240_000);

  it("the operator path (tenancy migrate -> migrateTenant) reports the version and keeps an up-to-date household ready", async () => {
    const x = await provisioned("mig-op");
    const r = await migrateTenant(provisionCtx(), x.hid);
    expect(r).toEqual({ applied: [], version: expectedTenantVersion() });
    const [reg] = await cpAdmin()`select status, schema_version from public.tenant_databases where household_id = ${x.hid}`;
    expect(reg).toEqual({ status: "ready", schema_version: expectedTenantVersion() });
  }, 120_000);

  it("the shipped household migrations are numbered without gaps and have stable checksums", () => {
    const list = tenantMigrations();
    expect(list.map((m) => m.version)).toEqual(list.map((_m, i) => i + 1));
    expect(tenantMigrations().map((m) => m.checksum)).toEqual(list.map((m) => m.checksum));
  });
});
