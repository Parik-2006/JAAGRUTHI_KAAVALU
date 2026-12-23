/* Applies SQL migrations in supabase/migrations to MIGRATION_DATABASE_URL, else DATABASE_URL
 * (or TEST_DATABASE_URL with --test). Phase 4: migrations run as the migration identity (the
 * database owner); the application itself should connect as the restricted jk_app role.
 * On plain Postgres it first applies supabase/local/0000_local_auth_shim.sql.
 * --reset drops and recreates schemas, and is refused for any non-local host. */
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { adoptOwnership, ownershipAdopted } from "../src/lib/server/tenancy/ownership";
import { loadEnv } from "./env";

loadEnv();
const args = new Set(process.argv.slice(2));
const url = args.has("--test") ? process.env.TEST_DATABASE_URL : (process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL);
if (!url) throw new Error("MIGRATION_DATABASE_URL or DATABASE_URL is not set");

/** `until` (tests only) stops after the named migration file, to build an older schema for upgrade tests. */
export async function migrate(dbUrl: string, reset: boolean, log = console.log, until?: string) {
  const host = new URL(dbUrl).hostname;
  const sql = postgres(dbUrl, { onnotice: () => {}, max: 1 });
  try {
    if (reset) {
      if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error("--reset refused for non-local database");
      await sql.unsafe(`drop schema if exists public cascade; drop schema if exists local_auth cascade;
        drop schema if exists auth cascade; drop schema if exists jk_meta cascade; create schema public;
        grant usage on schema public to public;`);
    }
    await sql.unsafe(`create schema if not exists jk_meta;
      create table if not exists jk_meta.migrations (name text primary key, applied_at timestamptz not null default now());`);
    const { exists } = (await sql`select to_regclass('auth.users') is not null as exists`)[0]!;
    const { shim } = (await sql`select to_regnamespace('local_auth') is not null as shim`)[0]!;
    if (!exists || shim) {
      await sql.unsafe(fs.readFileSync(path.join(process.cwd(), "supabase/local/0000_local_auth_shim.sql"), "utf8"));
      log("applied local auth shim");
    }
    const dir = path.join(process.cwd(), "supabase/migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (until && file > until) break;
      const done = await sql`select 1 from jk_meta.migrations where name = ${file}`;
      if (done.length) continue;
      await sql.begin(async (tx) => {
        await tx.unsafe(fs.readFileSync(path.join(dir, file), "utf8"));
        await tx`insert into jk_meta.migrations (name) values (${file})`;
      });
      log(`applied ${file}`);
    }
    // Phase 4.5: a database that opted in to non-superuser ownership keeps it after new migrations
    if (await ownershipAdopted(sql)) await adoptOwnership(sql, log);
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  migrate(url, args.has("--reset")).catch((e) => { console.error(e); process.exit(1); });
}
