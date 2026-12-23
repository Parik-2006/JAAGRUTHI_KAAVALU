/* Versioned schema of household databases (Phase 4.5): supabase/tenant/NNNN_name.sql.
 *
 * Each file is applied in its own transaction, under `SET LOCAL ROLE <tenant owner>` (so every object is
 * owned by the household's NOLOGIN owner, never by a superuser), under a transaction-scoped advisory lock
 * (concurrent upgrades of one database serialise), and is recorded in jk_tenant.schema_migrations with its
 * SHA-256 checksum. An applied file whose checksum changed is refused (historical tenant migrations are
 * never rewritten). A failure rolls back that file only: the database stays on its previous version and is
 * not marked migrated. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { ident } from "./naming";

export type TenantMigration = { version: number; name: string; sql: string; checksum: string };

export function tenantMigrations(dir = path.join(process.cwd(), "supabase/tenant")): TenantMigration[] {
  const out: TenantMigration[] = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const m = f.match(/^(\d{4})_([a-z0-9_]+)\.sql$/);
    if (!m) continue;
    const sql = fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n");
    out.push({ version: Number(m[1]), name: f, sql, checksum: createHash("sha256").update(sql, "utf8").digest("hex") });
  }
  out.forEach((m, i) => { if (m.version !== i + 1) throw new Error(`tenant migrations must be numbered 0001, 0002, ... (found ${m.name})`); });
  return out;
}

export const expectedTenantVersion = (list = tenantMigrations()) => list.at(-1)?.version ?? 0;

/** Applied version of a household database (0 when the baseline has not been applied). */
export async function tenantSchemaVersion(sql: postgres.Sql | postgres.TransactionSql): Promise<number> {
  const [r] = await sql`select to_regclass('jk_tenant.schema_migrations') is not null as ok`;
  if (!r!.ok) return 0;
  const [v] = await sql`select coalesce(max(version), 0)::int as v from jk_tenant.schema_migrations`;
  return v!.v as number;
}

/** The same, read by a login that reaches jk_tenant only through the household owner role (the provisioner:
 *  NOINHERIT, so without SET ROLE it cannot even see the schema). */
export async function tenantSchemaVersionAs(sql: postgres.Sql, ownerRole: string): Promise<number> {
  return sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${ident(ownerRole)}`);
    return tenantSchemaVersion(tx);
  }) as Promise<number>;
}

/** Applies pending migrations up to `upTo` (default: all). `sql` is a connection to the household
 *  database whose login can SET ROLE to `ownerRole` (the provisioner). Returns the versions applied. */
export async function applyTenantMigrations(sql: postgres.Sql, ownerRole: string, opts: { upTo?: number; list?: TenantMigration[]; log?: (s: string) => void } = {}) {
  const list = opts.list ?? tenantMigrations();
  const upTo = opts.upTo ?? expectedTenantVersion(list);
  const applied: number[] = [];
  for (const m of list) {
    if (m.version > upTo) break;
    const did = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('jk_tenant_schema_migrate'))`;
      await tx.unsafe(`set local role ${ident(ownerRole)}`);
      await tx`set local statement_timeout = '300s'`;
      const [have] = await tx`select to_regclass('jk_tenant.schema_migrations') is not null as ok`;
      if (have!.ok) {
        const [row] = await tx`select checksum from jk_tenant.schema_migrations where version = ${m.version}`;
        if (row) {
          if (row.checksum !== m.checksum) throw new Error(`TENANT_MIGRATION_CHECKSUM_MISMATCH:${m.version}`);
          return false;
        }
      } else if (m.version !== 1) {
        throw new Error("TENANT_BASELINE_MISSING");
      }
      await tx.unsafe(m.sql);
      await tx`insert into jk_tenant.schema_migrations (version, name, checksum) values (${m.version}, ${m.name}, ${m.checksum})`;
      return true;
    });
    if (did) { applied.push(m.version); opts.log?.(`applied tenant migration ${m.name}`); }
  }
  return applied;
}
