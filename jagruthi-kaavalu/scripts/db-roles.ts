/* Phase 4: provisions the restricted LOGIN roles for one database. Run once per database with an
 * ADMINISTRATOR connection (the migration identity), after `npm run db:migrate` has created the
 * NOLOGIN group roles jk_service and jk_maintenance (migration 0010).
 *
 *   npm run db:roles -- --check                 report the current role attributes (no changes)
 *   npm run db:roles -- --apply                 create/update jk_app and jk_worker
 *
 * Passwords come from JK_APP_DB_PASSWORD / JK_WORKER_DB_PASSWORD. When a variable is missing and
 * --generate is given, a random password is generated and written ONLY to .env.db-roles.local
 * (git-ignored), never printed. Passwords are sent as SCRAM-SHA-256 verifiers, so the plaintext
 * never appears in a SQL statement or a server log.
 *
 * Admin connection: MIGRATION_DATABASE_URL, else DATABASE_URL. The ordinary web application never
 * needs CREATEROLE: this script is the only place that uses it. */
import fs from "node:fs";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import postgres from "postgres";
import { loadEnv } from "./env";

export const APP_ROLE = "jk_app";
export const WORKER_ROLE = "jk_worker";

/** SCRAM-SHA-256 verifier in PostgreSQL's stored format (RFC 5802 / RFC 7677). */
export function scramVerifier(password: string, iterations = 4096) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw new Error(`invalid role or database name: ${s}`);
  return `"${s}"`;
};

export type RoleSpec = { name: string; password: string; memberOf: string[] };

/** Creates or updates restricted login roles. Idempotent. Never logs passwords. */
export async function provisionLoginRoles(adminUrl: string, specs: RoleSpec[], log = console.log) {
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const db = ((await sql`select current_database() as db`)[0]!).db as string;
    for (const group of ["jk_service", "jk_maintenance", "authenticated"]) {
      const [r] = await sql`select 1 from pg_roles where rolname = ${group}`;
      if (!r) throw new Error(`role ${group} is missing: run the Phase 4 migrations first (npm run db:migrate)`);
    }
    for (const s of specs) {
      const verifier = scramVerifier(s.password);
      const [exists] = await sql`select 1 from pg_roles where rolname = ${s.name}`;
      // NOINHERIT: the login role holds no privileges of its own; it can only SET ROLE to its groups
      const attrs = "login noinherit nosuperuser nocreatedb nocreaterole nobypassrls noreplication";
      await sql.unsafe(`${exists ? "alter" : "create"} role ${ident(s.name)} ${attrs} password '${verifier}'`);
      for (const g of s.memberOf) await sql.unsafe(`grant ${ident(g)} to ${ident(s.name)}`);
      await sql.unsafe(`grant connect on database ${ident(db as string)} to ${ident(s.name)}`);
      log(`${exists ? "updated" : "created"} login role ${s.name} (member of ${s.memberOf.join(", ")}) for database ${db}`);
    }
  } finally {
    await sql.end();
  }
}

/** Disables throwaway test logins after a test run (roles are cluster-wide and PostgreSQL grants
 *  CONNECT to PUBLIC by default, so an enabled test login could reach other databases). */
export async function disableLogins(adminUrl: string, names: string[]) {
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    for (const n of names) {
      const [r] = await sql`select 1 from pg_roles where rolname = ${n}`;
      if (r) await sql.unsafe(`alter role ${ident(n)} nologin password null`);
    }
  } finally { await sql.end(); }
}

export async function describeRoles(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await sql`select r.rolname, r.rolcanlogin login, r.rolsuper super, r.rolbypassrls bypassrls, r.rolcreatedb createdb,
        r.rolcreaterole createrole, r.rolinherit inherit,
        coalesce((select array_agg(g.rolname order by g.rolname) from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = r.oid), '{}') member_of
      from pg_roles r where r.rolname in ('jk_app', 'jk_worker', 'jk_service', 'jk_maintenance', 'authenticated', 'anon', 'service_role', session_user)
      order by 1`;
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("db-roles.ts")) {
  loadEnv();
  const args = new Set(process.argv.slice(2));
  const adminUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!adminUrl) throw new Error("MIGRATION_DATABASE_URL or DATABASE_URL must be set");
  const run = async () => {
    if (args.has("--apply")) {
      const generated: string[] = [];
      const pw = (envName: string) => {
        const v = process.env[envName];
        if (v) return v;
        if (!args.has("--generate")) throw new Error(`${envName} is not set (or pass --generate)`);
        const p = randomBytes(24).toString("base64url");
        generated.push(`${envName}=${p}`);
        return p;
      };
      await provisionLoginRoles(adminUrl, [
        { name: APP_ROLE, password: pw("JK_APP_DB_PASSWORD"), memberOf: ["authenticated", "jk_service"] },
        { name: WORKER_ROLE, password: pw("JK_WORKER_DB_PASSWORD"), memberOf: ["jk_maintenance"] },
      ]);
      if (generated.length) {
        fs.writeFileSync(".env.db-roles.local", `# Generated by scripts/db-roles.ts. Git-ignored. Do not share.\n${generated.join("\n")}\n`, { mode: 0o600 });
        console.log("generated passwords were written to .env.db-roles.local (not printed)");
      }
    }
    for (const r of await describeRoles(adminUrl)) console.log(JSON.stringify(r));
  };
  run().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
