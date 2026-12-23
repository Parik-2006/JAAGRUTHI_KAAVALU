import "server-only";
import postgres from "postgres";

type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

const g = globalThis as unknown as { __jkSql?: Sql };

/** The shared connection pool. Phase 4: the login role should be the restricted `jk_app`
 *  (scripts/db-roles.ts), which owns no privileges itself (NOINHERIT): every query runs inside
 *  asUser() or asService(), which assume a restricted role for that transaction only.
 *  Never run queries on db() directly: on a restricted login they fail closed. */
export function db(): Sql {
  if (!g.__jkSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not configured");
    g.__jkSql = postgres(url, {
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idle_timeout: 20,
      prepare: !url.includes("pooler.supabase.com:6543"), // transaction pooler cannot use prepared statements
      onnotice: () => {},
      types: { bigint: postgres.BigInt },
    });
  }
  return g.__jkSql;
}

/** Runs fn as the Postgres role `authenticated` with auth.uid() = userId, so RLS applies.
 *  `set local` is transaction-scoped: the role and claims end with the transaction, so they can
 *  never leak to the next request that reuses the pooled connection. */
export async function asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx.unsafe("set local role authenticated");
    return fn(tx);
  }) as Promise<T>;
}

/** Runs fn as the restricted role `jk_service` (Phase 4): not a superuser, no BYPASSRLS, only the
 *  explicit grants and per-table policies of migration 0010. Used only for server paths that
 *  have no end-user identity (device ingestion, notification fan-out, local-auth bookkeeping,
 *  rate limiting, server-written audit rows), after the caller was authenticated by other means.
 *  Even when DATABASE_URL is still a superuser (before role adoption), these transactions run
 *  with jk_service privileges. */
export async function asService<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().begin(async (tx) => {
    await tx.unsafe("set local role jk_service");
    return fn(tx);
  }) as Promise<T>;
}

/** Identity of the pooled connection itself (System health page). Reads only role metadata. */
export async function connectionIdentity() {
  const [r] = await db()`select session_user::text as login, r.rolsuper as superuser, r.rolbypassrls as bypassrls,
      r.rolcreatedb as createdb, r.rolcreaterole as createrole, r.rolinherit as inherit
    from pg_roles r where r.rolname = session_user`;
  return {
    login: r!.login as string, superuser: r!.superuser as boolean, bypassRls: r!.bypassrls as boolean,
    createDb: r!.createdb as boolean, createRole: r!.createrole as boolean, inherit: r!.inherit as boolean,
  };
}
