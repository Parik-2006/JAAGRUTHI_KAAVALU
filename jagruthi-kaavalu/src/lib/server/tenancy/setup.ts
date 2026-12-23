/* One-time cluster setup for database-per-household tenancy (Phase 4.5), run by an ADMINISTRATOR
 * connection (`npm run tenancy -- roles`). Idempotent. Creates:
 *   * NOLOGIN group roles jk_tenant_user, jk_tenant_service, jk_tenant_maint (no attributes; privileges
 *     exist only inside household databases, which each grant CONNECT to their own logins only);
 *   * the provisioner LOGIN (CREATEDB, CREATEROLE, NOT superuser, no BYPASSRLS, NOINHERIT), a member of the
 *     control-plane group jk_provisioning, with ADMIN OPTION (but not SET/INHERIT) on the three tenant
 *     groups so it can grant them to the household logins it creates.
 * CREATEROLE in PostgreSQL 16 lets the provisioner administer only roles it created; it cannot create
 * superusers or BYPASSRLS roles (verified in tests/tenancy/isolation.test.ts). */
import type postgres from "postgres";
import { ident, scramVerifier } from "./naming";

export const TENANT_GROUPS = ["jk_tenant_user", "jk_tenant_service", "jk_tenant_maint"] as const;

export async function ensureTenancyRoles(admin: postgres.Sql, opts: { provisionerLogin: string; provisionerPassword: string; controlDatabase: string; log?: (s: string) => void }) {
  const [me] = await admin`select rolsuper or rolcreaterole as ok from pg_roles where rolname = current_user`;
  if (!me?.ok) throw new Error("tenancy roles must be set up with an administrator connection (superuser or CREATEROLE)");
  const [cp] = await admin`select to_regclass('public.tenant_databases') is not null as ok`;
  if (!cp!.ok) throw new Error("the control plane is missing migration 0014 (run the migrations on it first)");
  for (const g of TENANT_GROUPS) {
    const [r] = await admin`select 1 from pg_roles where rolname = ${g}`;
    await admin.unsafe(`${r ? "alter" : "create"} role ${ident(g)} nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication`);
  }
  const p = opts.provisionerLogin;
  const [pr] = await admin`select 1 from pg_roles where rolname = ${p}`;
  await admin.unsafe(`${pr ? "alter" : "create"} role ${ident(p)} login noinherit nosuperuser createdb createrole nobypassrls noreplication password '${scramVerifier(opts.provisionerPassword)}'`);
  await admin.unsafe(`grant jk_provisioning to ${ident(p)} with set true, inherit false`);
  for (const g of TENANT_GROUPS) await admin.unsafe(`grant ${ident(g)} to ${ident(p)} with admin true, set false, inherit false`);
  await admin.unsafe(`grant connect on database ${ident(opts.controlDatabase)} to ${ident(p)}`);
  opts.log?.(`tenancy roles ready: groups ${TENANT_GROUPS.join(", ")}; provisioner ${p} (CREATEDB, CREATEROLE, not superuser)`);
}

/** Restricts CONNECT on a project-owned database to the listed logins (removes PUBLIC). Only for
 *  databases this project created (tests and the control plane); changing jk_dev or any other database
 *  is a separately approved adoption step (docs/setup/PHASE4_5_DEV_DATABASE_UPGRADE.md). */
export async function restrictDatabaseConnect(admin: postgres.Sql, database: string, logins: string[]) {
  await admin.unsafe(`revoke connect, temporary on database ${ident(database)} from public`);
  for (const l of logins) await admin.unsafe(`grant connect on database ${ident(database)} to ${ident(l)}`);
}
