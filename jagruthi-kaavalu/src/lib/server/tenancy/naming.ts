/* Server-generated, validated PostgreSQL identifiers for household databases (Phase 4.5).
 * Names never contain user input: they are derived from the household UUID with SHA-256, exactly like
 * public.tenant_database_name() in migration 0014, so a retried or concurrent provisioning of the same
 * household always converges on the same database instead of creating a second one. */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

export type TenantPrefix = "jk_t" | "jk_tt";
export const TENANT_DB_RE = /^jk_tt?_[0-9a-f]{16}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type TenantNames = { database: string; owner: string; runtime: string; maintenance: string };

export function tenantNames(householdId: string, prefix: TenantPrefix = "jk_t"): TenantNames {
  if (!UUID_RE.test(householdId)) throw new Error("household id must be a lower-case UUID");
  if (prefix !== "jk_t" && prefix !== "jk_tt") throw new Error("invalid tenant prefix");
  const database = `${prefix}_${createHash("sha256").update(`jk-tenant:${householdId}`, "utf8").digest("hex").slice(0, 16)}`;
  return { database, owner: `${database}_o`, runtime: database, maintenance: `${database}_m` };
}

/** Validates the four names of a registry row (defence against a tampered registry). */
export function assertTenantNames(n: TenantNames) {
  if (!TENANT_DB_RE.test(n.database) || n.owner !== `${n.database}_o` || n.runtime !== n.database || n.maintenance !== `${n.database}_m`) {
    throw new Error("TENANT_REGISTRY_INVALID");
  }
  return n;
}

/** Quotes a role or database identifier after strict validation (no user input reaches DDL). */
export function ident(s: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw new Error(`invalid identifier: ${s.slice(0, 64)}`);
  return `"${s}"`;
}

/** SCRAM-SHA-256 verifier in PostgreSQL's stored format (RFC 5802 / RFC 7677): the plaintext password
 *  never appears in a SQL statement or a server log. */
export function scramVerifier(password: string, iterations = 4096) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** 32 random bytes, URL-safe: a database password for a household login. */
export const newDbPassword = () => randomBytes(32).toString("base64url");
