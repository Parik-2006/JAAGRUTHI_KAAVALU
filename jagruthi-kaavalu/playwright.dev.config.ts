import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { loadTestEnv } from "./scripts/env";

/* Phase 4: the app under test connects as the restricted login jk_app_e2e (NOINHERIT member of
 * authenticated + jk_service, like production jk_app). tests/e2e/global-setup.ts provisions it with
 * this per-run password, which is generated here and never printed. Reset and seeding still use
 * the superuser URL. */
process.env.E2E_APP_DB_PASSWORD ??= randomBytes(18).toString("base64url");
// The isolated e2e database: E2E_DATABASE_URL, else TEST_DATABASE_URL's local credentials with the
// database name forced to jk_e2e (never jk_dev). Exported to the spec files and the global setup.
loadTestEnv();
if (!process.env.E2E_DATABASE_URL && process.env.TEST_DATABASE_URL) {
  const u = new URL(process.env.TEST_DATABASE_URL);
  if (!["localhost", "127.0.0.1", "::1"].includes(u.hostname)) throw new Error("e2e database must be local");
  u.pathname = "/jk_e2e";
  process.env.E2E_DATABASE_URL = u.toString();
}
const E2E_DB = process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e";
const appDbUrl = () => { const u = new URL(E2E_DB); u.username = "jk_app_e2e"; u.password = process.env.E2E_APP_DB_PASSWORD!; return u.toString(); };

/* Development-mode runtime regression suite: `npm run test:e2e:dev`.
 * Starts `next dev` in a separate, always-fresh build folder (.next-e2e-dev), so the first
 * login compiles /app cold — the condition that exposed "frame.join is not a function".
 * Uses the isolated jk_e2e database (reset and seeded by the global setup), never jk_dev. */
const PORT = 3101;
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: /auth-runtime\.spec\.ts/,
  timeout: 420_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", ...devices["Pixel 7"], channel: "chrome" },
  webServer: {
    command: `node -e "require('fs').rmSync('.next-e2e-dev',{recursive:true,force:true})" && npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/auth/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      NEXT_DIST_DIR: ".next-e2e-dev",
      DATABASE_URL: appDbUrl(),
      APP_URL: `http://localhost:${PORT}`, LOCAL_MAILBOX: "1", AUTH_MODE: "local",
    },
  },
});
