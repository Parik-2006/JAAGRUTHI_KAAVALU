import "server-only";
/* Tenant router (Phase 4.5): the only code that opens connections to household databases on behalf of
 * the web application. It is a security boundary:
 *
 *   * The household is never taken from the client. User requests: the household comes from the
 *     server-side session -> control-plane membership, and the route query RE-CHECKS that membership
 *     (and the role) in the same statement that reads the routing entry, for every tenant transaction.
 *     Device requests: the household comes from the device registry row of the authenticated device,
 *     with its assignment generation.
 *   * The registry entry must be ready, carry server-generated names, and match the schema version this
 *     code was built for. Anything else fails closed: TENANT_NOT_READY / TENANT_UPGRADE_REQUIRED /
 *     TENANT_REGISTRY_INVALID. There is no fallback to the shared database or to another household.
 *   * Inside the connected database, jk_tenant.identity must name the expected household, or the
 *     transaction is aborted (TENANT_IDENTITY_MISMATCH) and the pool is dropped.
 *   * The security context (user, household, role claims and the database role) is transaction-local
 *     (`set_config(..., true)`, `set local role`), so it cannot leak to the next request on a pooled
 *     connection, and a pool is bound to one household database and one credential version.
 * Repositories receive a `TenantTx` (a branded transaction), so household-database code cannot be called
 * with a control-plane transaction by accident (src/lib/server/tenancy/household.ts). */
import type postgres from "postgres";
import { asService } from "../db";
import { AppError } from "../errors";
import { tenantServer, tenantUrl } from "./config";
import { aadFor, decryptSecret } from "./secrets";
import { assertTenantNames } from "./naming";
import { TENANT_SCHEMA_VERSION } from "./version";
import { TenantUnavailable, isConnectionError, tenantPools } from "./pools";

declare const tenantBrand: unique symbol;
/** A transaction on ONE household database, opened by the router with a verified context. */
export type TenantTx = postgres.TransactionSql & { readonly [tenantBrand]: true };

export type TenantRoute = {
  householdId: string; database: string; login: string; credVersion: number;
  ct: { keyId: string; iv: Buffer; ciphertext: Buffer; tag: Buffer };
};

type RouteRow = {
  household_id: string; database_name: string; owner_role: string; runtime_login: string; maintenance_login: string; status: string;
  schema_version: number | null; login: string | null; version: number | null; key_id: string | null; iv: Buffer | null;
  ciphertext: Buffer | null; tag: Buffer | null; member_role?: string | null;
};

function toRoute(r: RouteRow | undefined): TenantRoute {
  if (!r) throw new AppError("TENANT_NOT_FOUND", 503);
  try {
    assertTenantNames({ database: r.database_name, owner: r.owner_role, runtime: r.runtime_login, maintenance: r.maintenance_login });
  } catch { throw new AppError("TENANT_REGISTRY_INVALID", 503); }
  if (r.status !== "ready") throw new AppError(r.status === "upgrade_required" ? "TENANT_UPGRADE_REQUIRED" : "TENANT_NOT_READY", 503);
  if (r.schema_version !== TENANT_SCHEMA_VERSION) throw new AppError("TENANT_UPGRADE_REQUIRED", 503);
  if (!r.login || r.login !== r.runtime_login || !r.version || !r.key_id || !r.iv || !r.ciphertext || !r.tag) throw new AppError("TENANT_CREDENTIALS_MISSING", 503);
  return { householdId: r.household_id, database: r.database_name, login: r.login, credVersion: r.version,
           ct: { keyId: r.key_id, iv: r.iv, ciphertext: r.ciphertext, tag: r.tag } };
}

const routeColumns = (tx: postgres.TransactionSql) => tx`t.household_id::text, t.database_name, t.owner_role, t.runtime_login, t.maintenance_login, t.status,
  t.schema_version, c.login, c.version, c.key_id, c.iv, c.ciphertext, c.tag`;

/** Route for a member of the household, re-checking membership and role in the control plane NOW. */
async function userRoute(userId: string, householdId: string, adminOnly: boolean): Promise<{ route: TenantRoute; role: "admin" | "member" }> {
  const [r] = await asService((tx) => tx<RouteRow[]>`
    select ${routeColumns(tx)}, m.role::text as member_role
      from public.household_members m
      join public.households h on h.id = m.household_id and h.archived_at is null
      join public.tenant_databases t on t.household_id = m.household_id
      left join public.tenant_credentials c on c.household_id = t.household_id and c.purpose = 'runtime' and c.retired_at is null
     where m.user_id = ${userId} and m.household_id = ${householdId}`);
  if (!r) throw new AppError("FORBIDDEN", 403);   // not (or no longer) a member: fail closed
  if (adminOnly && r.member_role !== "admin") throw new AppError("FORBIDDEN", 403);
  return { route: toRoute(r), role: r.member_role === "admin" ? "admin" : "member" };
}

/** Route for server paths that act for a household without a person (device ingestion, notification
 *  fan-out): the household id must come from an authenticated control-plane record, never a request. */
async function serviceRoute(householdId: string): Promise<TenantRoute> {
  const [r] = await asService((tx) => tx<RouteRow[]>`
    select ${routeColumns(tx)}
      from public.tenant_databases t
      left join public.tenant_credentials c on c.household_id = t.household_id and c.purpose = 'runtime' and c.retired_at is null
     where t.household_id = ${householdId}`);
  return toRoute(r);
}

async function open<T>(route: TenantRoute, claims: Record<string, unknown>, role: "jk_tenant_user" | "jk_tenant_service", fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  const pools = tenantPools();
  const spec = {
    database: route.database, credVersion: route.credVersion,
    url: () => tenantUrl(tenantServer(), route.database, route.login,
      decryptSecret(route.ct, aadFor(route.householdId, "runtime", route.credVersion))),
  };
  try {
    return await pools.with(spec, (sql) => sql.begin(async (tx) => {
      await tx.unsafe(`set local role ${role}`);
      const [id] = await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true) as c,
        (select household_id::text from jk_tenant.identity) as hid, current_database() as db`;
      if (!id || id.hid !== route.householdId || id.db !== route.database) {
        pools.invalidate(route.database);
        throw new AppError("TENANT_IDENTITY_MISMATCH", 503);
      }
      return fn(tx as TenantTx);
    }) as Promise<T>);
  } catch (e) {
    if (e instanceof TenantUnavailable) throw new AppError(e.code, 503, undefined, Math.max(1, Math.ceil(e.retryAfterMs / 1000)));
    // Phase 5.1: the same classification as the pool manager (previously a narrower list let e.g. 55000
    // "database is not currently accepting connections" escape as a raw error naming the database)
    if (isConnectionError(e)) throw new AppError("TENANT_UNAVAILABLE", 503);
    throw e;
  }
}

/** A member's request on their own household database (RLS as jk_tenant_user, claims {sub, hid, hrole}). */
export async function tenantUserTx<T>(userId: string, householdId: string, fn: (tx: TenantTx) => Promise<T>, opts: { adminOnly?: boolean } = {}): Promise<T> {
  const { route, role } = await userRoute(userId, householdId, !!opts.adminOnly);
  return open(route, { sub: userId, role: "authenticated", hid: householdId, hrole: role }, "jk_tenant_user", fn);
}

/** Service work for one household (no person): the caller must have authenticated the actor and taken
 *  householdId from the control plane. Claims carry the household only (no user identity). */
export async function tenantServiceTx<T>(householdId: string, fn: (tx: TenantTx) => Promise<T>, actor: { sub?: string } = {}): Promise<T> {
  const route = await serviceRoute(householdId);
  return open(route, { sub: actor.sub ?? null, role: "service", hid: householdId, hrole: "service" }, "jk_tenant_service", fn);
}

/** Whether a household's database is ready for traffic (UI states). Never throws for a missing entry. */
export async function tenantReadiness(householdId: string) {
  const [r] = await asService((tx) => tx`select status, schema_version, last_error_code, ready_at, updated_at
    from public.tenant_databases where household_id = ${householdId}`);
  if (!r) return { status: "unregistered" as const, compatible: false, errorCode: null as string | null };
  return {
    status: r.status as string, compatible: r.status === "ready" && r.schema_version === TENANT_SCHEMA_VERSION,
    errorCode: (r.last_error_code as string | null) ?? null, updatedAt: r.updated_at as Date,
  };
}
