import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTestEnv } from "../../scripts/env";
import postgres from "postgres";
import { migrate } from "../../scripts/migrate";
import { adoptOwnership } from "../../src/lib/server/tenancy/ownership";
import { seed } from "../../scripts/seed";
import { provisionLoginRoles } from "../../scripts/db-roles";

export default async function setup() {
  loadTestEnv();
  const url = process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e";
  await migrate(url, true, () => {});
  // Phase 4.5 (P4.5-18, opt-in for the throwaway e2e database): non-superuser ownership
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  try { await adoptOwnership(admin); } finally { await admin.end(); }
  const s = await seed(url, () => {});
  // Phase 4: the server under test runs as this restricted login (see playwright.config.ts)
  if (process.env.E2E_APP_DB_PASSWORD) {
    await provisionLoginRoles(url, [{ name: "jk_app_e2e", password: process.env.E2E_APP_DB_PASSWORD, memberOf: ["authenticated", "jk_service"] }], () => {});
  }
  fs.writeFileSync(path.join(os.tmpdir(), "jk-e2e-seed.json"), JSON.stringify(s));
}
