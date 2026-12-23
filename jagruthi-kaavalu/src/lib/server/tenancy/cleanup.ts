/* Cleanup of THROWAWAY test household databases (Phase 4.5). Never used for real households.
 *
 * A database is dropped only if EVERY check passes, in this order:
 *   1. exact allow-list pattern: jk_tt_<16 hex> (test tenant) or jk_tr_<16 hex>_<6 hex> (scratch restore of a
 *      test tenant); production tenants (jk_t_) and every other database never match;
 *   2. not a protected database (jk_dev, postgres, templates, the TENANCY_PROTECTED_DATABASES list and the
 *      database named by DATABASE_URL in .env.local);
 *   3. its jk_tenant.identity row says is_test = true and names the matching test tenant;
 *   4. when a test control plane is given, it is registered there as a test tenant (scratch copies: their
 *      source tenant is registered).
 * A name prefix alone is never treated as proof. A partially provisioned test database without an identity
 * row is dropped only if (4) registers it. Roles are dropped only for databases that were dropped, plus
 * orphaned jk_tt_ roles whose database does not exist. */
import fs from "node:fs";
import postgres from "postgres";

const TEST_TENANT_RE = /^jk_tt_([0-9a-f]{16})$/;
const SCRATCH_RE = /^jk_tr_([0-9a-f]{16})_[0-9a-f]{6}$/;

function protectedDatabases(env: NodeJS.ProcessEnv = process.env) {
  const s = new Set(["jk_dev", "postgres", "template0", "template1", ...(env.TENANCY_PROTECTED_DATABASES ?? "").split(",").map((x) => x.trim()).filter(Boolean)]);
  try {
    const raw = fs.readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.+)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
    if (raw) s.add(decodeURIComponent(new URL(raw).pathname.slice(1)));
  } catch { /* no .env.local */ }
  return s;
}

const withDb = (adminUrl: string, db: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; return u.toString(); };

export async function dropTestTenants(adminUrl: string, onlyRegisteredIn?: string, log: (s: string) => void = () => {}) {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const dropped: string[] = [];
  try {
    const dbs = (await admin`select datname from pg_database where datname like 'jk\_tt\_%' or datname like 'jk\_tr\_%'`).map((r) => r.datname as string)
      .sort((a, b) => Number(b.startsWith("jk_tr_")) - Number(a.startsWith("jk_tr_")));   // scratch copies first (they use the tenant's owner role)
    let registered: Set<string> | null = null;
    if (onlyRegisteredIn) {
      const [exists] = await admin`select 1 from pg_database where datname = ${onlyRegisteredIn}`;
      if (exists) {
        const cp = postgres(withDb(adminUrl, onlyRegisteredIn), { max: 1, onnotice: () => {} });
        try { registered = new Set((await cp`select database_name from public.tenant_databases where is_test`.catch(() => [])).map((r) => r.database_name as string)); }
        finally { await cp.end(); }
      }
    }
    const prot = protectedDatabases();
    for (const db of dbs) {
      const tenant = db.match(TEST_TENANT_RE), scratch = db.match(SCRATCH_RE);
      if ((!tenant && !scratch) || prot.has(db)) continue;
      const source = tenant ? db : `jk_tt_${scratch![1]}`;
      const t = postgres(withDb(adminUrl, db), { max: 1, onnotice: () => {} });
      let isTest = false, hasIdentity = false;
      try {
        const [i] = await t`select is_test, database_name from jk_tenant.identity`.catch(() => [] as postgres.Row[]);
        hasIdentity = !!i;
        isTest = !!i && i.is_test === true && i.database_name === source;
      } finally { await t.end(); }
      if (!hasIdentity && tenant && registered?.has(db)) isTest = true;   // partially provisioned, registered as a test tenant
      if (!isTest) { log(`skipped ${db}: not provably a test tenant`); continue; }
      if (registered && !registered.has(source)) { log(`skipped ${db}: ${source} is not registered in ${onlyRegisteredIn}`); continue; }
      await admin.unsafe(`drop database if exists "${db}" with (force)`);
      if (tenant) for (const r of [db, `${db}_m`, `${db}_o`]) await admin.unsafe(`drop role if exists "${r}"`);
      dropped.push(db);
    }
    const orphans = await admin`select r.rolname from pg_roles r where r.rolname ~ '^jk_tt_[0-9a-f]{16}(_m|_o)?$'
      and not exists (select 1 from pg_database d where d.datname = substring(r.rolname from '^(jk_tt_[0-9a-f]{16})'))
      and not exists (select 1 from pg_database d where d.datname like 'jk\_tr\_' || substring(r.rolname from '^jk_tt_([0-9a-f]{16})') || '\_%')`;
    for (const o of orphans) await admin.unsafe(`drop role if exists "${o.rolname as string}"`).catch(() => log(`kept role ${o.rolname as string}`));
  } finally { await admin.end(); }
  return dropped;
}
