/* Shared harness of the Phase 4.5 tenancy tests. Everything here targets THROWAWAY, project-owned
 * databases only: the control plane jk45_control_test and household databases named jk_tt_<16 hex>
 * (bound to is_test = true identities). Destructive helpers check, in this order: exact allow-list
 * pattern, not jk_dev, not the database of DATABASE_URL in .env.local, the tenant identity row says
 * is_test, and the database is registered as a test tenant in the test control plane. A name prefix
 * alone is never treated as proof. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTestEnv } from "../../scripts/env";

loadTestEnv();
export const CONTROL_DB = "jk45_control_test";
export const HARNESS_FILE = path.join(os.tmpdir(), "jk45-tenancy-harness.json");

export type Harness = {
  admin: string;            // superuser URL to the control plane (test setup only)
  appUrl: string;           // jk_app_t45 -> control plane (web runtime identity)
  workerUrl: string;        // jk_worker_t45 -> control plane (maintenance identity)
  provisioner: { login: string; password: string; url: string };
  server: { host: string; port: number; ssl: boolean };
  secretKeys: string;
};

export const TEST_URL = process.env.TEST_DATABASE_URL;
const readHarness = () => (TEST_URL && fs.existsSync(HARNESS_FILE) ? JSON.parse(fs.readFileSync(HARNESS_FILE, "utf8")) as Harness : null);
export let harness: Harness | null = readHarness();
/** For scripts that run the global setup in the same process (benchmark, screenshots): re-reads the file
 *  that setup() wrote. Modules imported afterwards (fixtures) see the new value. */
export function reloadHarness() { harness = readHarness(); if (!harness) throw new Error("tenancy harness file missing"); return harness; }

export const urlFor = (base: string, db: string, login?: string, password?: string) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  if (login) { u.username = login; u.password = password ?? ""; }
  return u.toString();
};

/** Applies the harness to process.env before server modules are imported. */
export function applyHarnessEnv(h: Harness) {
  process.env.DATABASE_URL = h.appUrl;
  process.env.TENANCY_MODE = "database";
  process.env.TENANT_SECRET_KEYS = h.secretKeys;
  process.env.TENANT_DATABASE_HOST = h.server.host;
  process.env.TENANT_DATABASE_PORT = String(h.server.port);
  process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-0123456789";
  process.env.AUTH_MODE = "local";
}

// Destructive cleanup lives in the application code so the operator CLI (cleanup-test) and the tests use
// exactly the same safety checks.
export { dropTestTenants } from "../../src/lib/server/tenancy/cleanup";
