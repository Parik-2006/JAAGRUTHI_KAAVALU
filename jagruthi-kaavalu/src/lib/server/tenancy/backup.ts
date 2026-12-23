/* Per-household backup and restore (Phase 4.5) with PostgreSQL's own tools (pg_dump / pg_restore).
 *
 * Who: the provisioner login (not a superuser) with `--role=<db>_o`, so the dump is taken AS the
 * household database's owner (RLS is enabled but not forced, so the owner reads every row) and a restore
 * recreates every object owned by that same NOLOGIN, non-superuser owner. After a restore the code
 * asserts that no object in the database is owned by a superuser (task P4.5-18 must survive restores).
 *
 * What: one custom-format archive per household plus a manifest (household id, database name, schema
 * version, per-table row counts, sha256 of the archive, tool versions). The manifest holds no passwords,
 * no connection strings and no household data. The archive itself DOES contain the household's private
 * data: it must be stored like the database (operator-controlled directory, not in the repository).
 *
 * Restore modes:
 *   verify  - restores into a scratch database (jk_tr_<16 hex>_<6 hex>, same owner role), compares row
 *             counts and identity with the manifest, checks ownership, and drops the scratch database;
 *   replace - disaster recovery of ONE household: requires the exact database name as confirmation, first
 *             verifies the archive in a scratch database, takes the household offline (registry status
 *             'provisioning', so the router refuses it), recreates the database from the archive under the
 *             same owner, re-validates it and marks it ready. If a step after the drop fails the registry
 *             says 'failed' and the same command can be run again (the archive was already verified).
 *             Writes made after the backup are lost; that is stated in the CLI output and documentation.
 * Never used on jk_dev or any non-tenant database (names are validated against the tenant pattern). */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type postgres from "postgres";
import { ident } from "./naming";
import { TenantError, asProvisioning, connectAs, errorCode, loadRegistry, setStatus, type ProvisionCtx } from "./provision";
import { tenantSchemaVersionAs } from "./tenant-migrations";

const run = promisify(execFile);

export function pgBin(env: NodeJS.ProcessEnv = process.env) {
  if (env.PG_BIN) return env.PG_BIN;
  const win = "C:\\Program Files\\PostgreSQL\\16\\bin";
  return process.platform === "win32" && fs.existsSync(win) ? win : "";
}
const tool = (name: string, env?: NodeJS.ProcessEnv) => { const b = pgBin(env); return b ? path.join(b, process.platform === "win32" ? `${name}.exe` : name) : name; };

/** Child-process environment: the provisioner password is passed ONLY to the child, never on a command line. */
function childEnv(ctx: ProvisionCtx) {
  return { ...process.env, PGPASSWORD: ctx.provisionerPassword, PGSSLMODE: ctx.server.ssl ? "require" : "prefer", PGCONNECT_TIMEOUT: "10" };
}
const connArgs = (ctx: ProvisionCtx, db: string) => ["-h", ctx.server.host, "-p", String(ctx.server.port), "-U", ctx.provisionerLogin, "-d", db];

const COUNT_TABLES = ["devices", "device_status", "sensor_readings", "telemetry_quarantine", "alert_events", "alert_acknowledgements", "incident_responses", "device_commands",
  "command_acknowledgements", "notification_logs", "simulation_sessions", "simulation_readings", "simulation_events", "audit_logs",
  "sensor_hourly", "sensor_hourly_dirty", "maintenance_runs"];

async function asOwner<T>(c: postgres.Sql, owner: string, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  return c.begin(async (tx) => { await tx.unsafe(`set local role ${ident(owner)}`); return fn(tx); }) as Promise<T>;
}

async function rowCounts(c: postgres.Sql, owner: string) {
  return asOwner(c, owner, async (tx) => {
    const out: Record<string, number> = {};
    for (const t of COUNT_TABLES) out[t] = Number((await tx.unsafe(`select count(*)::bigint as n from public.${ident(t)}`))[0]!.n);
    return out;
  });
}

export type BackupManifest = {
  format: "jaagruthi-kaavalu-household-backup"; formatVersion: 1;
  householdId: string; database: string; schemaVersion: number | null; createdAt: string;
  archive: string; archiveBytes: number; archiveSha256: string; rowCounts: Record<string, number>; pgDump: string;
};

export async function backupTenant(ctx: ProvisionCtx, hid: string, outDir: string): Promise<BackupManifest> {
  const { names, reg } = await loadRegistry(ctx, hid);
  if (!["ready", "upgrade_required", "archived"].includes(reg.status)) throw new TenantError("TENANT_NOT_READY");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = path.join(outDir, `${names.database}-${stamp}.dump`);
  const c = connectAs(ctx, names.database, ctx.provisionerLogin, ctx.provisionerPassword);
  let counts: Record<string, number>, version: number | null;
  try {
    counts = await rowCounts(c, names.owner);
    version = await tenantSchemaVersionAs(c, names.owner);
  } finally { await c.end({ timeout: 2 }); }
  await run(tool("pg_dump", ctx.env), [...connArgs(ctx, names.database), "--role", names.owner, "-Fc", "--no-password", "-f", archive],
    { env: childEnv(ctx), maxBuffer: 16 * 1024 * 1024 });
  const bytes = fs.readFileSync(archive);
  const { stdout: ver } = await run(tool("pg_dump", ctx.env), ["--version"]);
  const manifest: BackupManifest = {
    format: "jaagruthi-kaavalu-household-backup", formatVersion: 1, householdId: hid, database: names.database, schemaVersion: version,
    createdAt: new Date().toISOString(), archive: path.basename(archive), archiveBytes: bytes.length,
    archiveSha256: createHash("sha256").update(bytes).digest("hex"), rowCounts: counts, pgDump: ver.trim(),
  };
  fs.writeFileSync(`${archive}.manifest.json`, JSON.stringify(manifest, null, 2));
  await asProvisioning(ctx.control, (tx) => tx`insert into public.audit_logs (actor_type, household_id, action, target_type, target_id, details)
    values ('system', ${hid}, 'tenant.backup', 'tenant', ${names.database}, ${tx.json({ bytes: bytes.length, version })})`);
  return manifest;
}

export function readManifest(archive: string): BackupManifest {
  const m = JSON.parse(fs.readFileSync(`${archive}.manifest.json`, "utf8")) as BackupManifest;
  if (m.format !== "jaagruthi-kaavalu-household-backup" || m.formatVersion !== 1) throw new TenantError("BACKUP_MANIFEST_INVALID");
  const sha = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  if (sha !== m.archiveSha256) throw new TenantError("BACKUP_CHECKSUM_MISMATCH");
  return m;
}

/** Objects in the connected database owned by a superuser role (must be none). */
export async function superuserOwnedObjects(c: postgres.Sql) {
  return c`select kind, name from (
      select 'relation' kind, n.nspname || '.' || c.relname name, c.relowner owner from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'jk_tenant', 'auth')
      union all select 'function', n.nspname || '.' || p.proname, p.proowner from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'jk_tenant', 'auth')
      union all select 'schema', n.nspname, n.nspowner from pg_namespace n where n.nspname in ('jk_tenant', 'auth')
      union all select 'type', n.nspname || '.' || t.typname, t.typowner from pg_type t join pg_namespace n on n.oid = t.typnamespace
       where n.nspname in ('public', 'jk_tenant', 'auth') and t.typtype in ('e', 'd', 'c') and t.typrelid = 0
    ) o join pg_roles r on r.oid = o.owner where r.rolsuper order by 1, 2`;
}

async function createAsOwner(ctx: ProvisionCtx, db: string, owner: string) {
  await ctx.control.unsafe(`create database ${ident(db)} owner ${ident(owner)} template template0 encoding 'UTF8' allow_connections false`);
  await ctx.control.begin(async (tx) => {
    await tx.unsafe(`set local role ${ident(owner)}`);
    await tx.unsafe(`revoke all on database ${ident(db)} from public`);
    await tx.unsafe(`grant connect on database ${ident(db)} to ${ident(ctx.provisionerLogin)}`);
    await tx.unsafe(`alter database ${ident(db)} allow_connections true`);
    await tx.unsafe(`alter database ${ident(db)} set search_path = public, pg_temp`);
  });
}

/** DROP DATABASE as the owner role (the provisioner may SET ROLE to it but does not inherit it). The owner
 *  cannot terminate other roles' sessions (and is not given that power), so new connections are blocked
 *  first and the drop waits up to `waitMs` for existing sessions (e.g. idle pooled connections of the web
 *  application, closed after their idle timeout) to end; otherwise RESTORE_SESSIONS_ACTIVE. */
async function dropAsOwner(ctx: ProvisionCtx, db: string, owner: string, waitMs = 90_000) {
  const r = await ctx.control.reserve();
  try {
    await r.unsafe(`set role ${ident(owner)}`);
    const [exists] = await r`select 1 from pg_database where datname = ${db}`;
    if (!exists) return;
    await r.unsafe(`alter database ${ident(db)} allow_connections false`);
    const until = Date.now() + waitMs;
    for (;;) {
      try { await r.unsafe(`drop database if exists ${ident(db)}`); return; }
      catch (e) {
        if ((e as { code?: string }).code !== "55006" || Date.now() > until) {   // 55006: database is being accessed by other users
          await r.unsafe(`alter database ${ident(db)} allow_connections true`).catch(() => {});
          throw (e as { code?: string }).code === "55006" ? new TenantError("RESTORE_SESSIONS_ACTIVE") : e;
        }
        await new Promise((res) => setTimeout(res, 1000));
      }
    }
  } finally { await r.unsafe("reset role").catch(() => {}); r.release(); }
}

async function pgRestore(ctx: ProvisionCtx, db: string, owner: string, archive: string) {
  await run(tool("pg_restore", ctx.env), [...connArgs(ctx, db), "--role", owner, "--no-password", "--exit-on-error", "--single-transaction", archive],
    { env: childEnv(ctx), maxBuffer: 16 * 1024 * 1024 });
}

export type RestoreCheck = { database: string; identityOk: boolean; countsMatch: boolean; mismatches: string[]; superuserOwned: number; schemaVersion: number | null };

async function checkRestored(ctx: ProvisionCtx, db: string, owner: string, m: BackupManifest): Promise<RestoreCheck> {
  const c = connectAs(ctx, db, ctx.provisionerLogin, ctx.provisionerPassword);
  try {
    const [id] = await asOwner(c, owner, (tx) => tx`select household_id::text h, database_name d from jk_tenant.identity`);
    const counts = await rowCounts(c, owner);
    const mismatches = Object.keys(m.rowCounts).filter((k) => counts[k] !== m.rowCounts[k]);
    const su = await superuserOwnedObjects(c);
    return { database: db, identityOk: id?.h === m.householdId && id?.d === m.database, countsMatch: mismatches.length === 0, mismatches,
             superuserOwned: su.length, schemaVersion: await tenantSchemaVersionAs(c, owner) };
  } finally { await c.end({ timeout: 2 }); }
}

/** Restores the archive into a scratch database, checks it, and drops the scratch database. */
export async function verifyBackup(ctx: ProvisionCtx, archive: string, opts: { keep?: boolean } = {}) {
  const m = readManifest(archive);
  const { names } = await loadRegistry(ctx, m.householdId);
  if (names.database !== m.database) throw new TenantError("BACKUP_HOUSEHOLD_MISMATCH");
  const scratch = `${names.database.replace(/^jk_tt?_/, "jk_tr_")}_${randomBytes(3).toString("hex")}`;
  await createAsOwner(ctx, scratch, names.owner);
  try {
    await pgRestore(ctx, scratch, names.owner, archive);
    return await checkRestored(ctx, scratch, names.owner, m);
  } finally { if (!opts.keep) await dropAsOwner(ctx, scratch, names.owner); }
}

/** Disaster recovery of one household database from an archive. Destructive for that household's
 *  CURRENT database (replaced by the backup); requires the exact database name as confirmation. */
export async function replaceFromBackup(ctx: ProvisionCtx, archive: string, confirmDatabase: string) {
  const m = readManifest(archive);
  const { names, reg } = await loadRegistry(ctx, m.householdId);
  if (names.database !== m.database || confirmDatabase !== names.database) throw new TenantError("RESTORE_CONFIRMATION_REQUIRED");
  if (reg.status === "archived") throw new TenantError("TENANT_ARCHIVED");
  const previous = reg.status;
  await setStatus(ctx, m.householdId, "provisioning");   // the router refuses the household while it is replaced
  try {
    // 1. prove the archive restores and validates (scratch copy, dropped afterwards). PostgreSQL only lets a
    //    role with CREATEDB that also OWNS a database rename it, and the owner role deliberately has no
    //    CREATEDB, so the verified copy is not renamed into place: the archive is restored a second time.
    const chk = await verifyBackup(ctx, archive);
    if (!chk.identityOk || !chk.countsMatch || chk.superuserOwned) throw new TenantError("RESTORE_VALIDATION_FAILED");
    // 2. replace: drop the current database, recreate it empty under the same owner, restore, validate
    await dropAsOwner(ctx, names.database, names.owner);
    await createAsOwner(ctx, names.database, names.owner);
    await pgRestore(ctx, names.database, names.owner, archive);
    const live = await checkRestored(ctx, names.database, names.owner, m);
    if (!live.identityOk || !live.countsMatch || live.superuserOwned) throw new TenantError("RESTORE_VALIDATION_FAILED");
    await ctx.control.begin(async (tx) => {
      await tx.unsafe(`set local role ${ident(names.owner)}`);
      await tx.unsafe(`revoke all on database ${ident(names.database)} from public`);
      await tx.unsafe(`grant connect on database ${ident(names.database)} to ${ident(names.runtime)}, ${ident(names.maintenance)}, ${ident(ctx.provisionerLogin)}`);
    });
    await setStatus(ctx, m.householdId, "ready", { schemaVersion: m.schemaVersion ?? undefined });
    await asProvisioning(ctx.control, (tx) => tx`insert into public.audit_logs (actor_type, household_id, action, target_type, target_id, details)
      values ('system', ${m.householdId}, 'tenant.restore', 'tenant', ${names.database}, ${tx.json({ backupCreatedAt: m.createdAt })})`);
    return { database: names.database, restoredFrom: m.createdAt };
  } catch (e) {
    await setStatus(ctx, m.householdId, previous === "ready" ? "failed" : previous, { code: errorCode(e) }).catch(() => {});
    throw e;
  }
}
