import "server-only";
import fs from "node:fs";
import path from "node:path";
import { db } from "./db";

/* Phase 5.2: an application newer than its database must say so honestly.
 *
 * Since Phase 4 the server runs service queries as `jk_service` (migration 0010). On a database
 * that never received migration 0010, that role either lacks every grant (42501, which the API
 * would report as "You do not have permission to do that.") or does not exist (42704, a 500).
 * Both are really "the database schema is older than the code". When a query fails with one of
 * these schema-shaped errors, this guard compares jk_meta.migrations with the repository's
 * supabase/migrations and, if migrations are missing, the API answers 503
 * DATABASE_UPGRADE_REQUIRED instead.
 *
 * It runs only on the error path and caches its answer for 30 seconds. When it cannot tell (the
 * migration files are not on disk, or the restricted runtime login may not read jk_meta), it
 * returns null and the original error mapping applies unchanged: it never hides a genuine
 * permission refusal on an up-to-date database. */

const SCHEMA_ERROR_CODES = new Set(["42501", "42704", "42P01", "42703", "42883"]);
const CACHE_MS = 30_000;
let cache: { at: number; pending: number | null } | null = null;

export function isSchemaShapedError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && SCHEMA_ERROR_CODES.has(code);
}

/** Repository migrations not yet applied to DATABASE_URL, or null when it cannot be determined. */
export async function pendingMigrationCount(): Promise<number | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.pending;
  let pending: number | null = null;
  try {
    const files = fs.readdirSync(path.join(process.cwd(), "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
    const rows = await db()`select name from jk_meta.migrations`;
    const applied = new Set(rows.map((r) => r.name as string));
    pending = files.filter((f) => !applied.has(f)).length;
  } catch {
    pending = null;
  }
  cache = { at: Date.now(), pending };
  return pending;
}

/** True only when the error is schema-shaped AND the database is provably behind the code. */
export async function isOutdatedSchemaError(e: unknown): Promise<boolean> {
  if (!isSchemaShapedError(e)) return false;
  const pending = await pendingMigrationCount().catch(() => null);
  return pending !== null && pending > 0;
}

/** Tests only: forget the cached answer (e.g. after migrating the test database). */
export function resetSchemaGuardCache() { cache = null; }
