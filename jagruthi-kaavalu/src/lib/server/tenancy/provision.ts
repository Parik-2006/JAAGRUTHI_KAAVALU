/* Household database provisioning (Phase 4.5). Runs ONLY in the dedicated provisioner process
 * (`npm run tenancy -- worker --provisioner` or `npm run tenancy -- provision`), connected as the
 * provisioner login: CREATEDB + CREATEROLE, NOT a superuser, no BYPASSRLS, and a NOINHERIT member of the
 * control-plane group jk_provisioning. The web application has neither attribute.
 *
 * State machine (tenant_databases.status):
 *   pending -> provisioning -> applying_schema -> validating -> ready
 *                         \-> failed (job retried with back-off: retry_scheduled) -> provisioning ...
 * Every step is idempotent and resumes a partial previous attempt: roles and the database are created
 * only if missing (and then re-asserted), passwords are regenerated on every attempt (a crash can never
 * leave a working password that is not stored), schema files are applied by version, the identity
 * binding refuses a different household. A household is marked ready only after its database identity,
 * schema version, privileges and both logins were verified with real connections.
 * Nothing here drops a database or a role (cleanup of throwaway TEST tenants: tests/tenancy/teardown.ts). */
import postgres from "postgres";
import { aadFor, decryptSecret, encryptSecret, keyRing } from "./secrets";
import { assertTenantNames, ident, newDbPassword, scramVerifier, tenantNames, type TenantNames, type TenantPrefix } from "./naming";
import { applyTenantMigrations, expectedTenantVersion, tenantSchemaVersion, tenantSchemaVersionAs } from "./tenant-migrations";
import { tenantUrl } from "./config";

export type ProvisionCtx = {
  /** provisioner login connected to the CONTROL PLANE database */
  control: postgres.Sql;
  provisionerLogin: string;
  provisionerPassword: string;
  server: { host: string; port: number; ssl: boolean };
  env?: NodeJS.ProcessEnv;
  log?: (s: string) => void;
};

export class TenantError extends Error {
  constructor(public code: string) { super(code); }
}
/** Safe, bounded error code for registries, jobs and the UI (never a message with internal detail). */
export function errorCode(e: unknown): string {
  if (e instanceof TenantError) return e.code;
  const m = (e as { message?: string })?.message ?? "";
  const known = m.match(/^(TENANT_[A-Z_]+|[A-Z_]{4,40})(:\d+)?$/);
  if (known) return known[0].slice(0, 80);
  const code = (e as { code?: string })?.code;
  if (code === "28P01") return "TENANT_AUTH_FAILED";
  if (code === "3D000") return "TENANT_DATABASE_MISSING";
  if (code === "42501") return "TENANT_PERMISSION_DENIED";
  if (code === "ECONNREFUSED" || code === "CONNECT_TIMEOUT") return "TENANT_UNREACHABLE";
  return "TENANT_PROVISIONING_ERROR";
}

const GROUPS = { runtime: ["jk_tenant_user", "jk_tenant_service"], maintenance: ["jk_tenant_maint"] } as const;

export function asProvisioning<T>(control: postgres.Sql, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return control.begin(async (tx) => {
    await tx.unsafe("set local role jk_provisioning");
    return fn(tx);
  }) as Promise<T>;
}

export const connectAs = (ctx: ProvisionCtx, db: string, login: string, password: string) =>
  postgres(tenantUrl(ctx.server, db, login, password), { max: 1, onnotice: () => {}, connect_timeout: 10, idle_timeout: 5, prepare: true });

export async function setStatus(ctx: ProvisionCtx, hid: string, status: string, extra: { code?: string | null; schemaVersion?: number } = {}) {
  await asProvisioning(ctx.control, (tx) => tx`update public.tenant_databases set status = ${status}, updated_at = now(),
      last_error_code = case when ${status} in ('failed', 'retry_scheduled') then ${extra.code ?? null} else last_error_code end,
      last_error_at = case when ${status} in ('failed', 'retry_scheduled') then now() else last_error_at end,
      schema_version = coalesce(${extra.schemaVersion ?? null}::int, schema_version),
      ready_at = case when ${status} = 'ready' then coalesce(ready_at, now()) else ready_at end
    where household_id = ${hid}`);
}

type Registry = { household_id: string; database_name: string; owner_role: string; runtime_login: string; maintenance_login: string; status: string; is_test: boolean; credential_version: number };

export async function loadRegistry(ctx: ProvisionCtx, hid: string): Promise<{ reg: Registry; names: TenantNames; prefix: TenantPrefix }> {
  const [reg] = await asProvisioning(ctx.control, (tx) => tx<Registry[]>`select household_id, database_name, owner_role, runtime_login, maintenance_login, status,
      is_test, credential_version from public.tenant_databases where household_id = ${hid}`);
  if (!reg) throw new TenantError("TENANT_NOT_REGISTERED");
  const prefix: TenantPrefix = reg.database_name.startsWith("jk_tt_") ? "jk_tt" : "jk_t";
  const names = assertTenantNames({ database: reg.database_name, owner: reg.owner_role, runtime: reg.runtime_login, maintenance: reg.maintenance_login });
  const expected = tenantNames(hid, prefix);
  if (expected.database !== names.database) throw new TenantError("TENANT_REGISTRY_INVALID");
  if (reg.is_test !== (prefix === "jk_tt")) throw new TenantError("TENANT_REGISTRY_INVALID");
  return { reg, names, prefix };
}

/** Creates the three roles if missing and re-asserts their attributes. Refuses roles it does not
 *  administer (a pre-existing role of the same name that someone else created = collision). */
async function ensureRoles(ctx: ProvisionCtx, n: TenantNames, passwords: { runtime: string; maintenance: string }) {
  const c = ctx.control;
  const specs: [string, string, string | null][] = [
    [n.owner, "nologin", null],
    [n.runtime, "login", passwords.runtime],
    [n.maintenance, "login", passwords.maintenance],
  ];
  for (const [role, login, pw] of specs) {
    const [r] = await c`select r.oid, exists (select 1 from pg_auth_members m where m.roleid = r.oid
        and m.member = (select oid from pg_roles where rolname = current_user) and m.admin_option) as admin
      from pg_roles r where r.rolname = ${role}`;
    if (r && !r.admin) throw new TenantError("TENANT_ROLE_COLLISION");
    // PostgreSQL 16: a CREATEROLE (non-superuser) role may not even restate SUPERUSER, BYPASSRLS or
    // REPLICATION in ALTER ROLE; those are set (off) at CREATE time and verified below instead.
    const safe = `${login} noinherit nocreatedb nocreaterole connection limit ${login === "login" ? 10 : -1}`;
    const attrs = r ? safe : `${safe} nosuperuser nobypassrls noreplication`;
    const password = pw ? ` password '${scramVerifier(pw)}'` : login === "nologin" ? " password null" : "";
    await c.unsafe(`${r ? "alter" : "create"} role ${ident(role)} ${attrs}${password}`);
    const [a] = await c`select rolsuper or rolbypassrls or rolreplication or rolcreatedb or rolcreaterole as privileged from pg_roles where rolname = ${role}`;
    if (!a || a.privileged) throw new TenantError("TENANT_ROLE_PRIVILEGED");
  }
  // provisioner may SET ROLE to the owner (CREATE DATABASE ... OWNER, schema DDL) but does not inherit it
  await c.unsafe(`grant ${ident(n.owner)} to ${ident(ctx.provisionerLogin)} with set true, inherit false`);
  for (const g of GROUPS.runtime) await c.unsafe(`grant ${ident(g)} to ${ident(n.runtime)} with set true, inherit false`);
  for (const g of GROUPS.maintenance) await c.unsafe(`grant ${ident(g)} to ${ident(n.maintenance)} with set true, inherit false`);
}

/** CREATE DATABASE (never inside a transaction) with connections disabled until PUBLIC has been
 *  revoked, so no foreign session can ever be open on a new household database. */
async function ensureDatabase(ctx: ProvisionCtx, n: TenantNames) {
  const c = ctx.control;
  const [d] = await c`select pg_get_userbyid(datdba) as owner from pg_database where datname = ${n.database}`;
  if (!d) {
    await c.unsafe(`create database ${ident(n.database)} owner ${ident(n.owner)} template template0 encoding 'UTF8' allow_connections false`);
    ctx.log?.(`created database ${n.database}`);
  } else if (d.owner !== n.owner) {
    throw new TenantError("TENANT_NAME_COLLISION");
  }
  // privileges on a database can only be revoked by their grantor (the owner): act as the owner
  await c.begin(async (tx) => {
    await tx.unsafe(`set local role ${ident(n.owner)}`);
    await tx.unsafe(`revoke all on database ${ident(n.database)} from public`);
    await tx.unsafe(`grant connect on database ${ident(n.database)} to ${ident(n.runtime)}, ${ident(n.maintenance)}, ${ident(ctx.provisionerLogin)}`);
    await tx.unsafe(`alter database ${ident(n.database)} allow_connections true`);
    // statement timeout and search path are database defaults; role-level settings cannot widen them
    await tx.unsafe(`alter database ${ident(n.database)} set search_path = public, pg_temp`);
  });
}

/** Real connections as both household logins: identity, version, attributes, CONNECT boundary. */
export async function validateTenant(ctx: ProvisionCtx, hid: string, n: TenantNames, passwords: { runtime: string; maintenance: string }) {
  const expected = expectedTenantVersion();
  const rt = connectAs(ctx, n.database, n.runtime, passwords.runtime);
  try {
    // NOINHERIT login: it reads household data only after assuming one of its groups (as the router does)
    await rt.begin(async (tx) => {
      await tx.unsafe("set local role jk_tenant_service");
      const [id] = await tx`select household_id::text as h, database_name as d, current_database() as cur from jk_tenant.identity`;
      if (!id || id.h !== hid || id.d !== n.database || id.cur !== n.database) throw new TenantError("TENANT_IDENTITY_MISMATCH");
      if (await tenantSchemaVersion(tx) !== expected) throw new TenantError("TENANT_SCHEMA_INCOMPATIBLE");
    });
    const [a] = await rt`select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls from pg_roles where rolname = current_user`;
    if (!a || a.rolsuper || a.rolcreatedb || a.rolcreaterole || a.rolbypassrls) throw new TenantError("TENANT_ROLE_PRIVILEGED");
    const ownerReachable = await rt.begin((tx) => tx.unsafe(`set local role ${ident(n.owner)}`)).then(() => true, () => false);
    if (ownerReachable) throw new TenantError("TENANT_ROLE_PRIVILEGED");
    const [pub] = await rt`select exists (select 1 from pg_database d, aclexplode(d.datacl) x where d.datname = current_database() and x.grantee = 0) as public_connect,
        d.datacl is null as default_acl from pg_database d where d.datname = current_database()`;
    if (pub!.public_connect || pub!.default_acl) throw new TenantError("TENANT_PUBLIC_CONNECT");
  } finally { await rt.end({ timeout: 2 }); }
  const mt = connectAs(ctx, n.database, n.maintenance, passwords.maintenance);
  try {
    await mt.begin(async (tx) => {
      await tx.unsafe("set local role jk_tenant_maint");
      const [id] = await tx`select household_id::text as h from jk_tenant.identity`;
      if (!id || id.h !== hid) throw new TenantError("TENANT_IDENTITY_MISMATCH");
    });
  } finally { await mt.end({ timeout: 2 }); }
  return expected;
}

async function storeCredentials(ctx: ProvisionCtx, hid: string, n: TenantNames, passwords: { runtime: string; maintenance: string }) {
  return asProvisioning(ctx.control, async (tx) => {
    const [r] = await tx`update public.tenant_databases set credential_version = credential_version + 1, updated_at = now()
      where household_id = ${hid} returning credential_version`;
    const version = r!.credential_version as number;
    for (const purpose of ["runtime", "maintenance"] as const) {
      await tx`update public.tenant_credentials set retired_at = now() where household_id = ${hid} and purpose = ${purpose} and retired_at is null`;
      const ct = encryptSecret(passwords[purpose], aadFor(hid, purpose, version), ctx.env);
      await tx`insert into public.tenant_credentials (household_id, purpose, login, version, key_id, iv, ciphertext, tag)
        values (${hid}, ${purpose}, ${purpose === "runtime" ? n.runtime : n.maintenance}, ${version}, ${ct.keyId}, ${ct.iv}, ${ct.ciphertext}, ${ct.tag})`;
    }
    return version;
  });
}

export type ProvisionResult = { householdId: string; database: string; status: "ready"; schemaVersion: number; createdDatabase: boolean };

/** Provisions (or resumes provisioning of) one registered household. Serialised per household with a
 *  session advisory lock: a concurrent attempt fails fast with TENANT_PROVISIONING_BUSY (the job layer
 *  retries it later) instead of racing. */
export async function provisionTenant(ctx: ProvisionCtx, hid: string): Promise<ProvisionResult> {
  const { reg, names } = await loadRegistry(ctx, hid);
  if (reg.status === "archived") throw new TenantError("TENANT_ARCHIVED");
  const lock = await ctx.control.reserve();
  let stage = "lock";
  try {
    const [l] = await lock`select pg_try_advisory_lock(hashtext(${"jk-provision:" + names.database})) as ok`;
    if (!l!.ok) throw new TenantError("TENANT_PROVISIONING_BUSY");
    try {
      const [existedRow] = await ctx.control`select 1 from pg_database where datname = ${names.database}`;
      const passwords = { runtime: newDbPassword(), maintenance: newDbPassword() };
      await setStatus(ctx, hid, "provisioning");
      stage = "roles";
      await ensureRoles(ctx, names, passwords);
      stage = "database";
      await ensureDatabase(ctx, names);
      await setStatus(ctx, hid, "applying_schema");
      stage = "schema";
      const t = connectAs(ctx, names.database, ctx.provisionerLogin, ctx.provisionerPassword);
      try {
        await applyTenantMigrations(t, names.owner, { log: ctx.log });
        await t.begin(async (tx) => {
          await tx.unsafe(`set local role ${ident(names.owner)}`);
          await tx`select jk_tenant.bind_identity(${hid}::uuid, ${names.database}, ${reg.is_test})`;
        });
      } finally { await t.end({ timeout: 2 }); }
      await setStatus(ctx, hid, "validating");
      stage = "validate";
      const version = await validateTenant(ctx, hid, names, passwords);
      await storeCredentials(ctx, hid, names, passwords);
      await asProvisioning(ctx.control, async (tx) => {
        await tx`update public.tenant_credentials set verified_at = now() where household_id = ${hid} and retired_at is null`;
        await tx`insert into public.audit_logs (actor_type, household_id, action, target_type, target_id, details)
          values ('system', ${hid}, 'tenant.provisioned', 'tenant', ${names.database}, ${tx.json({ schema_version: version, resumed: !!existedRow })})`;
      });
      await setStatus(ctx, hid, "ready", { schemaVersion: version });
      return { householdId: hid, database: names.database, status: "ready", schemaVersion: version, createdDatabase: !existedRow };
    } finally {
      await lock`select pg_advisory_unlock(hashtext(${"jk-provision:" + names.database}))`;
    }
  } catch (e) {
    const code = errorCode(e);
    // operator log only (CLI / worker console); never stored, never returned to a browser
    ctx.log?.(`provisioning ${names.database} stopped at ${stage}: ${code} (${String((e as Error)?.message ?? "").slice(0, 200)})`);
    if (code !== "TENANT_PROVISIONING_BUSY" && code !== "TENANT_NOT_REGISTERED") {
      await setStatus(ctx, hid, "failed", { code }).catch(() => {});
      await asProvisioning(ctx.control, (tx) => tx`insert into public.audit_logs (actor_type, household_id, action, target_type, target_id, outcome, details)
        values ('system', ${hid}, 'tenant.provision_failed', 'tenant', ${names.database}, 'rejected', ${tx.json({ code })})`).catch(() => {});
    }
    throw e instanceof TenantError ? e : new TenantError(code);
  } finally {
    lock.release();
  }
}

/** Rotates both household-login passwords (database credentials, NOT device secrets): new SCRAM
 *  verifiers, new encrypted rows (new version), verification with real connections, then the old rows
 *  are retired. PostgreSQL keeps one password per role, so the old password stops working the moment the
 *  ALTER ROLE commits; pools holding it are invalidated by credential version (pools.ts). If the process
 *  stops between ALTER ROLE and storing, the household is unreachable until `rotate` is re-run (which
 *  generates fresh passwords): a fail-closed state, recorded as TENANT_CREDENTIALS_ROTATING. */
export async function rotateTenantCredentials(ctx: ProvisionCtx, hid: string) {
  const { reg, names } = await loadRegistry(ctx, hid);
  if (reg.status !== "ready") throw new TenantError("TENANT_NOT_READY");
  const passwords = { runtime: newDbPassword(), maintenance: newDbPassword() };
  await asProvisioning(ctx.control, (tx) => tx`update public.tenant_databases set last_error_code = 'TENANT_CREDENTIALS_ROTATING', last_error_at = now() where household_id = ${hid}`);
  for (const [role, pw] of [[names.runtime, passwords.runtime], [names.maintenance, passwords.maintenance]] as const) {
    await ctx.control.unsafe(`alter role ${ident(role)} password '${scramVerifier(pw)}'`);
  }
  await validateTenant(ctx, hid, names, passwords);
  const version = await storeCredentials(ctx, hid, names, passwords);
  await asProvisioning(ctx.control, async (tx) => {
    await tx`update public.tenant_credentials set verified_at = now() where household_id = ${hid} and retired_at is null`;
    await tx`update public.tenant_databases set last_error_code = null where household_id = ${hid} and last_error_code = 'TENANT_CREDENTIALS_ROTATING'`;
    await tx`insert into public.audit_logs (actor_type, household_id, action, target_type, target_id, details)
      values ('system', ${hid}, 'tenant.credentials_rotated', 'tenant', ${names.database}, ${tx.json({ version })})`;
  });
  return version;
}

/** Applies pending household-schema migrations to one ready tenant and records the new version. A tenant
 *  whose upgrade fails keeps its previous version and is marked upgrade_required (routing refuses it). */
export async function migrateTenant(ctx: ProvisionCtx, hid: string, opts: { upTo?: number } = {}) {
  const { reg, names } = await loadRegistry(ctx, hid);
  if (!["ready", "upgrade_required"].includes(reg.status)) throw new TenantError("TENANT_NOT_READY");
  const t = connectAs(ctx, names.database, ctx.provisionerLogin, ctx.provisionerPassword);
  try {
    const applied = await applyTenantMigrations(t, names.owner, { upTo: opts.upTo, log: ctx.log });
    const v = await tenantSchemaVersionAs(t, names.owner);
    const expected = expectedTenantVersion();
    await setStatus(ctx, hid, v === expected ? "ready" : "upgrade_required", { schemaVersion: v });
    return { applied, version: v };
  } catch (e) {
    const v = await tenantSchemaVersionAs(t, names.owner).catch(() => null);
    await setStatus(ctx, hid, "upgrade_required", { schemaVersion: v ?? undefined }).catch(() => {});
    await asProvisioning(ctx.control, (tx) => tx`update public.tenant_databases set last_error_code = ${errorCode(e)}, last_error_at = now() where household_id = ${hid}`).catch(() => {});
    throw e;
  } finally { await t.end({ timeout: 2 }); }
}

/** Master-key rotation (re-wrap): re-encrypts every LIVE tenant credential that is not under the active
 *  key with the active key (same database passwords, same AAD). Run after adding a new key to
 *  TENANT_SECRET_KEYS and making it TENANT_SECRET_ACTIVE_KEY; the old key can be removed from the
 *  environment once this reports remaining = 0. Idempotent; each row is updated in its own statement. */
export async function rewrapTenantCredentials(ctx: ProvisionCtx) {
  const active = keyRing(ctx.env).active;
  const rows = await asProvisioning(ctx.control, (tx) => tx`select id, household_id::text, purpose, version, key_id, iv, ciphertext, tag
    from public.tenant_credentials where retired_at is null and key_id <> ${active}`);
  let rewrapped = 0;
  const failed: string[] = [];
  for (const r of rows) {
    const aad = aadFor(r.household_id as string, r.purpose as string, r.version as number);
    let plain: string;
    // one undecryptable credential (missing old key, tampered row) must not stop the others: it is
    // reported (household id only) and stays as it is for the operator to repair (rotate) it
    try { plain = decryptSecret({ keyId: r.key_id, iv: r.iv, ciphertext: r.ciphertext, tag: r.tag }, aad, ctx.env); }
    catch { failed.push(r.household_id as string); continue; }
    const ct = encryptSecret(plain, aad, ctx.env);
    const u = await asProvisioning(ctx.control, (tx) => tx`update public.tenant_credentials set key_id = ${ct.keyId}, iv = ${ct.iv}, ciphertext = ${ct.ciphertext}, tag = ${ct.tag}
      where id = ${r.id} and key_id = ${r.key_id} and retired_at is null`);
    rewrapped += u.count;
  }
  const [left] = await asProvisioning(ctx.control, (tx) => tx`select count(*)::int n from public.tenant_credentials where retired_at is null and key_id <> ${active}`);
  if (failed.length) ctx.log?.(`re-wrap: ${failed.length} credential(s) could not be decrypted; rotate them: ${[...new Set(failed)].join(", ")}`);
  return { active, rewrapped, remaining: left!.n as number, failedHouseholds: [...new Set(failed)] };
}
