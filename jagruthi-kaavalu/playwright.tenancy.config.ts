import { defineConfig, devices } from "@playwright/test";
import { loadTestEnv } from "./scripts/env";

/* Phase 5.1: browser tests of the production build in DATABASE tenancy mode (one PostgreSQL database per
 * household). Uses only the throwaway Phase 4.5 harness: control plane jk45_control_test and household
 * databases jk_tt_<16 hex>; never jk_dev. The server is started by the spec itself (it needs the harness
 * that the global setup creates). Run alone: npx playwright test -c playwright.tenancy.config.ts */
loadTestEnv();
export default defineConfig({
  testDir: "tests/e2e-tenancy",
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./tests/e2e-tenancy/global-setup.ts",
  use: { trace: "retain-on-failure", ...devices["Pixel 7"], channel: "chrome" },
});
