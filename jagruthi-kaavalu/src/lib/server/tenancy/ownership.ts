/* Phase 4.5 tasks P4.5-18 / P4.5-19: least-privilege OWNERSHIP of the control plane, and mode-specific
 * restriction of the jk_service role.
 *
 * Until now every table, sequence, type and SECURITY DEFINER function was owned by the superuser that ran
 * the migrations, so each SECURITY DEFINER function executed with superuser rights. adoptOwnership() moves
 * every object of the application schemas (public, auth, jk_meta, local_auth) to jk_owner: NOLOGIN, not a
 * superuser, no CREATEDB / CREATEROLE / BYPASSRLS / REPLICATION. Tables and functions move TOGETHER, so a
 * definer function still owns (and therefore reads, RLS being enabled but not forced) the tables it
 * aggregates: results are unchanged, only the ceiling of what a function could do is lowered.
 *
 * OPT-IN ONLY. This is not a migration: `npm run db:migrate` never changes ownership of an existing
 * database. It runs when an operator calls `npm run tenancy -- adopt-ownership` (protected databases such
 * as jk_dev are refused unless a separately approved adoption names them, see
 * docs/setup/PHASE4_5_DEV_DATABASE_UPGRADE.md), or a test harness opts its throwaway database in. Once a
 * database is adopted (jk_meta.ownership_adoption exists) the migration runner re-applies it after every
 * run, because objects created by a superuser-run migration are superuser-owned again.
 * Idempotent; extension-owned objects are left alone; it verifies the result and fails if anything in the
 * application schemas is still superuser-owned or if any table forces RLS. */
import type postgres from "postgres";

export const OWNED_SCHEMAS = ["public", "auth", "jk_meta", "local_auth"] as const;
const OWNER = "jk_owner";

type Sql = postgres.Sql | postgres.TransactionSql;
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function ensureOwnerRole(sql: Sql) {
  await sql.unsafe(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = '${OWNER}') then
      create role ${OWNER} nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication;
    end if; end $$`);
  const [r] = await sql`select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication, rolcanlogin from pg_roles where rolname = ${OWNER}`;
  if (!r || r.rolsuper || r.rolcreatedb || r.rolcreaterole || r.rolbypassrls || r.rolreplication || r.rolcanlogin) throw new Error("OWNER_ROLE_PRIVILEGED");
}

/** Objects in the application schemas owned by a superuser (excluding extension members). */
export async function superuserOwned(sql: Sql) {
  return sql`
    with ext as (select objid, classid from pg_depend where deptype = 'e')
    select 'relation' kind, n.nspname || '.' || c.relname name from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner
     where r.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]}) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
       and not exists (select 1 from ext where ext.objid = c.oid and ext.classid = 'pg_class'::regclass)
    union all
    select 'function', n.nspname || '.' || p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
     where r.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]})
       and not exists (select 1 from ext where ext.objid = p.oid and ext.classid = 'pg_proc'::regclass)
    union all
    select 'type', n.nspname || '.' || t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace join pg_roles r on r.oid = t.typowner
     where r.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]}) and t.typtype in ('e', 'd')
       and not exists (select 1 from ext where ext.objid = t.oid and ext.classid = 'pg_type'::regclass)
    union all
    select 'schema', n.nspname from pg_namespace n join pg_roles r on r.oid = n.nspowner
     where r.rolsuper and n.nspname = any(${OWNED_SCHEMAS.filter((s) => s !== "public")})
    order by 1, 2`;
}

/** Moves every superuser-owned object of the application schemas to jk_owner. Must run as a superuser
 *  (or the current owner). Returns how many objects changed owner. */
export async function adoptOwnership(admin: postgres.Sql, log: (s: string) => void = () => {}) {
  return admin.begin(async (tx) => {
    await ensureOwnerRole(tx);
    const [{ db }] = await tx`select current_database() db` as unknown as [{ db: string }];
    // platform_database_info() reports pg_database_size(current_database()), which needs CONNECT
    await tx.unsafe(`grant connect on database ${q(db)} to ${OWNER}`);
    let moved = 0;
    for (const s of OWNED_SCHEMAS.filter((x) => x !== "public")) {
      const [e] = await tx`select 1 from pg_namespace n join pg_roles r on r.oid = n.nspowner where n.nspname = ${s} and r.rolsuper`;
      if (e) { await tx.unsafe(`alter schema ${q(s)} owner to ${OWNER}`); moved++; }
    }
    const rels = await tx`
      select n.nspname s, c.relname r, c.relkind k from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles o on o.oid = c.relowner
       where o.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]}) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
         and not exists (select 1 from pg_depend d where d.objid = c.oid and d.classid = 'pg_class'::regclass and d.deptype = 'e')
         -- sequences owned by a table column follow their table
         and not (c.relkind = 'S' and exists (select 1 from pg_depend d where d.objid = c.oid and d.classid = 'pg_class'::regclass
                                               and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')))
       order by c.relkind = 'S', n.nspname, c.relname`;
    for (const x of rels) {
      const kind = x.k === "S" ? "sequence" : x.k === "v" ? "view" : x.k === "m" ? "materialized view" : x.k === "f" ? "foreign table" : "table";
      await tx.unsafe(`alter ${kind} ${q(x.s as string)}.${q(x.r as string)} owner to ${OWNER}`);
      moved++;
    }
    const fns = await tx`
      select p.oid::regprocedure::text sig, p.prokind k from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles o on o.oid = p.proowner
       where o.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]})
         and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')`;
    for (const f of fns) {
      await tx.unsafe(`alter ${f.k === "p" ? "procedure" : f.k === "a" ? "aggregate" : "function"} ${f.sig as string} owner to ${OWNER}`);
      moved++;
    }
    const types = await tx`
      select n.nspname s, t.typname t from pg_type t join pg_namespace n on n.oid = t.typnamespace join pg_roles o on o.oid = t.typowner
       where o.rolsuper and n.nspname = any(${[...OWNED_SCHEMAS]}) and t.typtype in ('e', 'd')
         and not exists (select 1 from pg_depend d where d.objid = t.oid and d.classid = 'pg_type'::regclass and d.deptype = 'e')`;
    for (const t of types) {
      await tx.unsafe(`alter type ${q(t.s as string)}.${q(t.t as string)} owner to ${OWNER}`);
      moved++;
    }
    // extension members (e.g. citext's comparison functions) stay with the extension's owner; migrations
    // revoked PUBLIC's EXECUTE in the application schemas, so the new owner is granted it explicitly
    const extFns = await tx`select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = any(${[...OWNED_SCHEMAS]}) and p.prokind = 'f'
        and exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')
        and not has_function_privilege(${OWNER}, p.oid, 'EXECUTE')`;
    for (const f of extFns) await tx.unsafe(`grant execute on function ${f.sig as string} to ${OWNER}`);
    await tx.unsafe(`create table if not exists jk_meta.ownership_adoption (adopted_at timestamptz not null default now(), owner text not null, objects int not null)`);
    await tx.unsafe(`alter table jk_meta.ownership_adoption owner to ${OWNER}`);
    await tx`insert into jk_meta.ownership_adoption (owner, objects) values (${OWNER}, ${moved})`;
    const left = await superuserOwned(tx);
    if (left.length) throw new Error(`OWNERSHIP_INCOMPLETE: ${left.slice(0, 5).map((r) => r.name).join(", ")}`);
    const forced = await tx`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = any(${[...OWNED_SCHEMAS]}) and c.relforcerowsecurity`;
    if (forced.length) throw new Error(`FORCE_RLS_PRESENT: ${forced.map((r) => r.relname).join(", ")}`);
    log(`ownership: ${moved} object(s) moved to ${OWNER}`);
    return moved;
  });
}

/** True when this database has opted in (the migration runner then re-applies adoption after migrating). */
export async function ownershipAdopted(sql: Sql) {
  const [r] = await sql`select to_regclass('jk_meta.ownership_adoption') is not null a`;
  return !!r?.a;
}

/* ------------------------------------------------------------------ P4.5-19: jk_service by mode
 * In database mode household data lives in household databases; the control plane's copies of the
 * household tables must not be read or written by the web application's service paths. Revoking them
 * turns any code path that still touches them into an immediate permission error instead of silently
 * writing household data into the shared database. Shared mode restores the Phase 4 grants. */
export const HOUSEHOLD_DATA_TABLES = ["sensor_readings", "alert_events", "alert_acknowledgements", "device_commands",
  "command_acknowledgements", "notification_logs", "incident_responses"] as const;

export async function applyServiceModePrivileges(sql: Sql, mode: "shared" | "database") {
  const t = HOUSEHOLD_DATA_TABLES.map((x) => `public.${q(x)}`).join(", ");
  if (mode === "database") {
    await sql.unsafe(`revoke all on ${t} from jk_service`);
  } else {
    // exactly the Phase 4 grants (migration 0010)
    await sql.unsafe(`grant select, insert on public.sensor_readings to jk_service;
      grant select, insert, update on public.alert_events, public.device_commands to jk_service;
      grant select, insert on public.alert_acknowledgements, public.command_acknowledgements, public.notification_logs to jk_service;
      grant select, insert on public.incident_responses to jk_service;
      grant update (status, detail, attempts, next_attempt_at, last_attempt_at) on public.notification_logs to jk_service`);   // Phase 5 (0016)
  }
}
