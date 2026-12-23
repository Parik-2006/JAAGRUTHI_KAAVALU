/* Phase 4.5 tenancy configuration. Pure (no database access); imported by the web server, the worker
 * and the CLI. Every value is validated: an invalid configuration stops the process instead of
 * silently falling back to another mode (docs/setup/PHYSICAL_TENANCY_LOCAL_SETUP.md). */

export type TenancyMode = "shared" | "database";

/** TENANCY_MODE: "shared" (default, Phase 4 behaviour: one database, RLS) or "database" (control plane +
 *  one PostgreSQL database per household). Anything else is a configuration error, never "shared". */
export function tenancyMode(env: NodeJS.ProcessEnv = process.env): TenancyMode {
  const v = (env.TENANCY_MODE ?? "shared").trim();
  if (v === "shared" || v === "database") return v;
  throw new Error(`TENANCY_MODE must be "shared" or "database" (got "${v.slice(0, 20)}")`);
}

const int = (env: NodeJS.ProcessEnv, name: string, def: number, min: number, max: number) => {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  return n;
};

export type PoolLimits = {
  /** connections per household database pool */
  perTenant: number;
  /** most household pools cached at once (least recently used, idle ones are closed first) */
  maxPools: number;
  /** most tenant transactions in flight in this process (a global semaphore) */
  globalMax: number;
  /** close a pool after it has been idle this long */
  idleMs: number;
  /** wait at most this long for a slot before TENANT_POOL_SATURATED */
  acquireTimeoutMs: number;
  /** statement_timeout inside household databases */
  statementTimeoutMs: number;
  /** first back-off after a failed connection; doubles up to 60 s (no retry storm) */
  failureBackoffMs: number;
};

/** Defaults sized for a local PostgreSQL with max_connections = 100 (Phase 4.5 audit): at most
 *  16 pools x 2 connections = 32 tenant connections per process, 20 concurrent tenant transactions.
 *  These are PER PROCESS: the web server, the worker and every CLI run each have their own pools, so
 *  the cluster-wide total is the sum (docs/architecture/TENANT_ROUTING_AND_PROVISIONING.md). */
export function poolLimits(env: NodeJS.ProcessEnv = process.env): PoolLimits {
  const l: PoolLimits = {
    perTenant: int(env, "TENANT_POOL_PER_TENANT", 2, 1, 10),
    maxPools: int(env, "TENANT_POOL_MAX_POOLS", 16, 1, 500),
    globalMax: int(env, "TENANT_POOL_GLOBAL_MAX", 20, 1, 1000),
    idleMs: int(env, "TENANT_POOL_IDLE_MS", 60_000, 1_000, 3_600_000),
    acquireTimeoutMs: int(env, "TENANT_POOL_ACQUIRE_TIMEOUT_MS", 5_000, 100, 120_000),
    statementTimeoutMs: int(env, "TENANT_STATEMENT_TIMEOUT_MS", 15_000, 100, 600_000),
    failureBackoffMs: int(env, "TENANT_FAILURE_BACKOFF_MS", 2_000, 100, 60_000),
  };
  return l;
}

/** Where household databases live: host and port only (never credentials). TENANT_DATABASE_HOST /
 *  TENANT_DATABASE_PORT, else the host and port of DATABASE_URL (same PostgreSQL cluster). */
export function tenantServer(env: NodeJS.ProcessEnv = process.env): { host: string; port: number; ssl: boolean } {
  const base = env.DATABASE_URL ? new URL(env.DATABASE_URL) : null;
  const host = env.TENANT_DATABASE_HOST ?? base?.hostname;
  if (!host) throw new Error("TENANT_DATABASE_HOST (or DATABASE_URL) is required in database tenancy mode");
  const port = Number(env.TENANT_DATABASE_PORT ?? base?.port ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("TENANT_DATABASE_PORT is invalid");
  return { host, port, ssl: env.TENANT_DATABASE_SSL === "require" };
}

/** Builds a connection URL for one household login. The password is only ever held in memory. */
export function tenantUrl(server: { host: string; port: number; ssl: boolean }, database: string, login: string, password: string) {
  const u = new URL("postgres://placeholder@localhost/x");
  u.hostname = server.host;
  u.port = String(server.port);
  u.username = login;
  u.password = password;
  u.pathname = `/${database}`;
  if (server.ssl) u.searchParams.set("sslmode", "require");
  return u.toString();
}

/** Refuses administrative tenancy operations that would target the user's development database or
 *  the database the web application uses. Tenancy scripts never fall back to DATABASE_URL. */
export function assertSafeAdminTarget(url: string, env: NodeJS.ProcessEnv = process.env, purpose = "this operation") {
  const db = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!db) throw new Error(`${purpose}: the connection URL names no database`);
  const protectedDbs = new Set((env.TENANCY_PROTECTED_DATABASES ?? "jk_dev").split(",").map((s) => s.trim()).filter(Boolean));
  if (protectedDbs.has(db) && env.TENANCY_ALLOW_PROTECTED !== db) {
    throw new Error(`${purpose}: refused for protected database "${db}" (separately approved adoption sets TENANCY_ALLOW_PROTECTED=${db})`);
  }
  return db;
}
