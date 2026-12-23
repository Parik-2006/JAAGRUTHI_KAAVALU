import fs from "node:fs";
/** Minimal .env.local loader for scripts (Next.js loads it itself at runtime). */
export function loadEnv(file = ".env.local") {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2]?.replace(/^"|"$/g, "") ?? "";
  }
}

/** Settings that belong to the owner's actual installation (the jk_dev control plane, its operator
 *  connections, its credential-encryption keys and the TENANCY_ALLOW_PROTECTED guard override).
 *  Phase 5.2: once .env.local holds them, a test process must never inherit them. */
export const INSTALLATION_ONLY_KEYS = [
  "MIGRATION_DATABASE_URL", "MAINTENANCE_DATABASE_URL", "PROVISIONER_DATABASE_URL", "CONTROL_ADMIN_URL", "LEGACY_SOURCE_URL",
  "TENANT_SECRET_KEYS", "TENANT_SECRET_ACTIVE_KEY", "TENANCY_ALLOW_PROTECTED",
] as const;

/** loadEnv() for test runners: the test settings of .env.local (TEST_DATABASE_URL, SESSION_SECRET, ...) are
 *  kept, the installation-only keys are set to "" and TENANCY_MODE to "shared" (tests that need database
 *  mode set it themselves). Empty values also stop Next.js and a child loadEnv() from reading the real
 *  values from .env.local, because neither overwrites a variable that is already defined. */
export function loadTestEnv(file = ".env.local") {
  loadEnv(file);
  for (const k of INSTALLATION_ONLY_KEYS) process.env[k] = "";
  process.env.TENANCY_MODE = "shared";
}
