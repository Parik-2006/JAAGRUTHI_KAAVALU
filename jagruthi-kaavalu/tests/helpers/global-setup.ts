import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { loadTestEnv } from "../../scripts/env";
import postgres from "postgres";
import { migrate } from "../../scripts/migrate";
import { adoptOwnership } from "../../src/lib/server/tenancy/ownership";
import { disableLogins, provisionLoginRoles } from "../../scripts/db-roles";

/** Where the restricted test login URLs are handed to the test files (never committed, never printed). */
export const ROLE_FILE = path.join(os.tmpdir(), "jk-test-roles.json");

export default async function setup() {
  loadTestEnv();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.warn("TEST_DATABASE_URL not set: integration tests will be skipped"); return; }
  await migrate(url, true, () => {});
  // Phase 4.5 (P4.5-18, opt-in for this throwaway database): every object owned by the non-superuser
  // jk_owner, so the Phase 4 exact-count tests also prove SECURITY DEFINER functions work without superuser
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  try { await adoptOwnership(admin); } finally { await admin.end(); }
  // Phase 4: throwaway restricted login roles for the isolated test database. Server modules under
  // test connect as jk_app_test (NOINHERIT member of authenticated + jk_service), exactly like the
  // production jk_app, so any remaining superuser-only request path fails the suite.
  const app = randomBytes(18).toString("base64url"), worker = randomBytes(18).toString("base64url");
  await provisionLoginRoles(url, [
    { name: "jk_app_test", password: app, memberOf: ["authenticated", "jk_service"] },
    { name: "jk_worker_test", password: worker, memberOf: ["jk_maintenance"] },
  ], () => {});
  const withLogin = (user: string, pw: string) => { const u = new URL(url); u.username = user; u.password = pw; return u.toString(); };
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ app: withLogin("jk_app_test", app), worker: withLogin("jk_worker_test", worker) }), { mode: 0o600 });
  // teardown: the logins exist only while tests run
  return async () => {
    await disableLogins(url, ["jk_app_test", "jk_worker_test"]);
    fs.rmSync(ROLE_FILE, { force: true });
  };
}
