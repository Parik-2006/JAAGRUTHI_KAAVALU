/* Phase 4.5 test infrastructure: a throwaway control plane (jk45_control_test) in database tenancy mode
 * with test-only names (jk_tt_), a non-superuser test provisioner, restricted control-plane logins, and
 * CONNECT restricted on every project-owned test database. Teardown drops only provable test tenants and
 * disables the test logins. Never touches jk_dev. */
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { migrate } from "../../scripts/migrate";
import { disableLogins, provisionLoginRoles } from "../../scripts/db-roles";
import { ensureTenancyRoles, restrictDatabaseConnect } from "../../src/lib/server/tenancy/setup";
import { adoptOwnership, applyServiceModePrivileges } from "../../src/lib/server/tenancy/ownership";
import { CONTROL_DB, HARNESS_FILE, TEST_URL, dropTestTenants, urlFor, type Harness } from "./harness";

const LOGINS = { provisioner: "jk_provisioner_t45", app: "jk_app_t45", worker: "jk_worker_t45" };

export default async function setup() {
  if (!TEST_URL) { console.warn("TEST_DATABASE_URL not set: tenancy tests will be skipped"); return; }
  const testDb = new URL(TEST_URL).pathname.slice(1);
  if (testDb === "jk_dev") throw new Error("TEST_DATABASE_URL must not point at jk_dev");
  const admin = postgres(TEST_URL, { max: 1, onnotice: () => {} });
  try {
    // leftovers of an interrupted previous run (provable test tenants only), then a fresh control plane
    await dropTestTenants(TEST_URL, CONTROL_DB);
    await admin.unsafe(`drop database if exists ${CONTROL_DB} with (force)`);
    await admin.unsafe(`create database ${CONTROL_DB}`);
  } finally { await admin.end(); }
  const controlAdmin = urlFor(TEST_URL, CONTROL_DB);
  await migrate(controlAdmin, true, () => {});
  const cp = postgres(controlAdmin, { max: 1, onnotice: () => {} });
  const pw = { provisioner: randomBytes(18).toString("base64url"), app: randomBytes(18).toString("base64url"), worker: randomBytes(18).toString("base64url") };
  try {
    await cp`update public.tenancy_settings set mode = 'database', name_prefix = 'jk_tt', changed_at = now()`;
    await ensureTenancyRoles(cp, { provisionerLogin: LOGINS.provisioner, provisionerPassword: pw.provisioner, controlDatabase: CONTROL_DB });
    // Tasks P4.5-18/19 (opt-in for this throwaway control plane): non-superuser ownership, and jk_service
    // without access to the control plane's household-data tables in database mode
    await adoptOwnership(cp);
    await applyServiceModePrivileges(cp, "database");
  } finally { await cp.end(); }
  await provisionLoginRoles(controlAdmin, [
    { name: LOGINS.app, password: pw.app, memberOf: ["authenticated", "jk_service"] },
    { name: LOGINS.worker, password: pw.worker, memberOf: ["jk_maintenance"] },
  ], () => {});
  // Task P4.5-20: project-owned test databases no longer accept PUBLIC connections.
  const a2 = postgres(TEST_URL, { max: 1, onnotice: () => {} });
  try {
    await restrictDatabaseConnect(a2, CONTROL_DB, [LOGINS.provisioner, LOGINS.app, LOGINS.worker]);
    await restrictDatabaseConnect(a2, testDb, ["jk_app_test", "jk_worker_test"].filter(Boolean));
    const [upg] = await a2`select 1 from pg_database where datname = 'jk_upgrade'`;
    if (upg) await restrictDatabaseConnect(a2, "jk_upgrade", []);   // migration-upgrade test database (project-owned)
    const [e2e] = await a2`select 1 from pg_database where datname = 'jk_e2e'`;
    if (e2e) {
      const logins = (await a2`select rolname from pg_roles where rolname in ('jk_app_e2e', 'jk_worker_e2e')`).map((r) => r.rolname as string);
      await restrictDatabaseConnect(a2, "jk_e2e", logins);
    }
  } finally { await a2.end(); }
  const u = new URL(TEST_URL);
  const h: Harness = {
    admin: controlAdmin,
    appUrl: urlFor(TEST_URL, CONTROL_DB, LOGINS.app, pw.app),
    workerUrl: urlFor(TEST_URL, CONTROL_DB, LOGINS.worker, pw.worker),
    provisioner: { login: LOGINS.provisioner, password: pw.provisioner, url: urlFor(TEST_URL, CONTROL_DB, LOGINS.provisioner, pw.provisioner) },
    server: { host: u.hostname, port: Number(u.port || 5432), ssl: false },
    secretKeys: `t1:${randomBytes(32).toString("base64")}`,
  };
  fs.writeFileSync(HARNESS_FILE, JSON.stringify(h), { mode: 0o600 });
  const adminUrl = TEST_URL;
  return async () => {
    await dropTestTenants(adminUrl, CONTROL_DB);
    await disableLogins(adminUrl, [LOGINS.provisioner, LOGINS.app, LOGINS.worker]);
    fs.rmSync(HARNESS_FILE, { force: true });
  };
}
