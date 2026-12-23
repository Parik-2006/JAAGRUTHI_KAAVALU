/* Phase 4.5 operator CLI for database-per-household tenancy:  npm run tenancy -- <command> [options]
 *
 * Connections come ONLY from explicit variables (never DATABASE_URL, which is the web application's):
 *   CONTROL_ADMIN_URL         administrator connection to the control plane   (roles, setup only)
 *   PROVISIONER_DATABASE_URL  provisioner login -> control plane             (provision, migrate, rotate, rewrap, backup, restore)
 *   MAINTENANCE_DATABASE_URL  maintenance login -> control plane             (worker, status, rollup, sync, retention)
 *   TENANT_SECRET_KEYS / TENANT_SECRET_ACTIVE_KEY   credential encryption keys (outside the database and the repository)
 *   TENANT_DATABASE_HOST / TENANT_DATABASE_PORT     where household databases live (default: the control plane's host)
 * Every URL is refused if it targets a protected database (jk_dev by default) unless TENANCY_ALLOW_PROTECTED
 * names it; jk_dev adoption is a separately approved procedure (docs/setup/PHASE4_5_DEV_DATABASE_UPGRADE.md).
 * No command prints a password, a key, a ciphertext or a connection string with credentials. */
import postgres from "postgres";
import { loadEnv } from "./env";
import { assertSafeAdminTarget, tenancyMode } from "../src/lib/server/tenancy/config";
import { newMasterKey } from "../src/lib/server/tenancy/secrets";
import { ensureTenancyRoles } from "../src/lib/server/tenancy/setup";
import { migrateTenant, provisionTenant, rewrapTenantCredentials, rotateTenantCredentials, type ProvisionCtx } from "../src/lib/server/tenancy/provision";
import { backfillTenant, maintenancePass, retentionTenant, runDeviceJobs, type MaintCtx } from "../src/lib/server/tenancy/maintenance";
import { runProvisionJobs, runWorker } from "../src/lib/server/tenancy/worker";
import { TenantPoolManager } from "../src/lib/server/tenancy/pools";
import { backupTenant, replaceFromBackup, verifyBackup } from "../src/lib/server/tenancy/backup";
import { dropTestTenants } from "../src/lib/server/tenancy/cleanup";
import { retryJob } from "../src/lib/server/tenancy/jobs";
import { adoptOwnership, applyServiceModePrivileges } from "../src/lib/server/tenancy/ownership";

loadEnv();
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const VALUE_OPTS = new Set(["--id", "--provisioner", "--concurrency", "--hours", "--days", "--out", "--file", "--replace", "--household", "--confirm", "--control"]);
const positional = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && VALUE_OPTS.has(rest[i - 1]!)));
const log = (s: string) => console.log(s);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function need(name: string) {
  const v = process.env[name];
  if (!v) { console.error(`${name} is not set (see docs/setup/PHASE4_5_TENANCY_SETUP.md)`); process.exit(2); }
  assertSafeAdminTarget(v, process.env, `npm run tenancy -- ${cmd}`);
  return v;
}
function server() {
  const base = new URL(process.env.PROVISIONER_DATABASE_URL || process.env.MAINTENANCE_DATABASE_URL || process.env.CONTROL_ADMIN_URL || "postgres://localhost:5432/x");
  return { host: process.env.TENANT_DATABASE_HOST ?? base.hostname, port: Number(process.env.TENANT_DATABASE_PORT ?? (base.port || 5432)), ssl: process.env.TENANT_DATABASE_SSL === "require" };
}
function provCtx(): ProvisionCtx & { close: () => Promise<void> } {
  const url = need("PROVISIONER_DATABASE_URL");
  const u = new URL(url);
  const control = postgres(url, { max: 2, onnotice: () => {} });
  return { control, provisionerLogin: decodeURIComponent(u.username), provisionerPassword: decodeURIComponent(u.password), server: server(), env: process.env, log,
           close: () => control.end({ timeout: 5 }) };
}
function maintCtx(): MaintCtx & { close: () => Promise<void> } {
  const control = postgres(need("MAINTENANCE_DATABASE_URL"), { max: 3, onnotice: () => {} });
  const pools = new TenantPoolManager();
  return { control, server: server(), pools, env: process.env, log, owner: `cli-${process.pid}`,
           close: async () => { await pools.shutdown(); await control.end({ timeout: 5 }); } };
}
const hidArg = () => { const h = positional[0]; if (!h || !UUID.test(h)) { console.error("give a household id (UUID)"); process.exit(2); } return h; };

async function main() {
  switch (cmd) {
    case "new-key": {
      // printed for the operator to store OUTSIDE the repository and the database (e.g. a protected .env.local)
      log(`${opt("id") ?? "v" + Date.now().toString(36)}:${newMasterKey()}`);
      log("Add it to TENANT_SECRET_KEYS (comma-separated), set TENANT_SECRET_ACTIVE_KEY to its id, then run: npm run tenancy -- rewrap");
      return;
    }
    case "roles": {
      const url = need("CONTROL_ADMIN_URL");
      const login = opt("provisioner") ?? "jk_provisioner";
      const pw = process.env.PROVISIONER_PASSWORD;
      if (!pw || pw.length < 16) { console.error("set PROVISIONER_PASSWORD (16+ characters) for the provisioner login"); process.exit(2); }
      const admin = postgres(url, { max: 1, onnotice: () => {} });
      try { await ensureTenancyRoles(admin, { provisionerLogin: login, provisionerPassword: pw, controlDatabase: decodeURIComponent(new URL(url).pathname.slice(1)), log }); }
      finally { await admin.end(); }
      return;
    }
    case "status": {
      const c = postgres(need("MAINTENANCE_DATABASE_URL"), { max: 1, onnotice: () => {} });
      try {
        const rows = await c.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return tx`
          select t.status, count(*)::int n, min(t.updated_at) oldest_change from public.tenant_databases t group by 1 order by 1`; });
        const jobs = await c.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return tx`
          select kind, status, count(*)::int n from public.tenant_jobs where status <> 'succeeded' group by 1, 2 order by 1, 2`; });
        const [mode] = await c.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return tx`select mode from public.tenancy_settings`; });
        log(`control-plane mode: ${mode?.mode}  (this process: TENANCY_MODE=${tenancyMode()})`);
        log("household databases:"); for (const r of rows) log(`  ${String(r.status).padEnd(18)} ${r.n}`);
        log("open jobs (provisioning jobs are visible to the provisioner only):"); for (const j of jobs) log(`  ${String(j.kind).padEnd(15)} ${String(j.status).padEnd(16)} ${j.n}`);
      } finally { await c.end(); }
      return;
    }
    case "provision": {
      const p = provCtx();
      try {
        if (flag("pending")) { for (let i = 0; i < 100; i++) { const r = await runProvisionJobs(p, `cli-${process.pid}`, 5); if (!r.length) break; log(JSON.stringify(r)); } }
        else { const r = await provisionTenant(p, hidArg()); log(`ready: ${r.database} (schema ${r.schemaVersion}, created now: ${r.createdDatabase})`); }
      } finally { await p.close(); }
      return;
    }
    case "migrate": {
      const p = provCtx();
      try {
        const ids = flag("all")
          ? (await p.control.begin(async (tx) => { await tx.unsafe("set local role jk_provisioning"); return tx`select household_id::text h from public.tenant_databases where status in ('ready', 'upgrade_required') order by 1`; })).map((r) => r.h as string)
          : [hidArg()];
        for (const h of ids) {
          try { const r = await migrateTenant(p, h); log(`${h}: version ${r.version} (${r.applied.length} applied)`); }
          catch (e) { log(`${h}: FAILED ${(e as Error).message} (left as upgrade_required; others continue)`); }
        }
      } finally { await p.close(); }
      return;
    }
    case "rotate": { const p = provCtx(); try { log(`credentials rotated: version ${await rotateTenantCredentials(p, hidArg())}`); } finally { await p.close(); } return; }
    case "rewrap": { const p = provCtx(); try { log(JSON.stringify(await rewrapTenantCredentials(p))); } finally { await p.close(); } return; }
    case "worker": {
      const m = maintCtx();
      const p = process.env.PROVISIONER_DATABASE_URL ? provCtx() : null;
      const ac = new AbortController();
      process.on("SIGINT", () => ac.abort()); process.on("SIGTERM", () => ac.abort());
      try { await runWorker(m, p, { once: flag("once"), signal: ac.signal, log: (s) => log(`${new Date().toISOString()} ${s}`) }); }
      finally { await m.close(); await p?.close(); }
      return;
    }
    case "device-jobs": { const m = maintCtx(); try { log(JSON.stringify(await runDeviceJobs(m, 50))); } finally { await m.close(); } return; }
    case "rollup": case "sync": {
      const m = maintCtx();
      try {
        const only = positional[0] ? [hidArg()] : undefined;
        const r = await maintenancePass(m, { only, rollup: cmd === "rollup", sync: true, concurrency: Number(opt("concurrency") ?? 2) });
        for (const x of r) log(`${x.hid.slice(0, 8)}… ${x.ok ? "ok" : "FAILED " + x.code}${x.rollup ? ` rollup ${x.rollup.processed}h` : ""}${x.sync ? ` sync ${x.sync.applied ? "applied" : x.sync.reason}` : ""}`);
      } finally { await m.close(); }
      return;
    }
    case "backfill": { const m = maintCtx(); try { log(JSON.stringify(await backfillTenant(m, hidArg(), { windowHours: Number(opt("hours") ?? 24), dryRun: flag("dry-run") }))); } finally { await m.close(); } return; }
    case "retention": {
      const m = maintCtx();
      try { log(JSON.stringify(await retentionTenant(m, hidArg(), { days: Number(opt("days") ?? 30), execute: flag("execute") }))); }
      finally { await m.close(); }
      return;
    }
    case "backup": {
      const p = provCtx();
      try { const r = await backupTenant(p, hidArg(), opt("out") ?? "backups"); log(`backup written: ${r.archive} (${r.archiveBytes} bytes, sha256 ${r.archiveSha256.slice(0, 16)}…)`); log("The archive contains this household's private data: store it like the database."); }
      finally { await p.close(); }
      return;
    }
    case "restore": {
      const p = provCtx();
      const file = opt("file");
      if (!file) { console.error("--file <archive.dump> is required"); process.exit(2); }
      try {
        if (opt("replace")) { log(JSON.stringify(await replaceFromBackup(p, file, opt("replace")!))); log("Writes made after the backup was taken are NOT in the restored database."); }
        else log(JSON.stringify(await verifyBackup(p, file, { keep: flag("keep") })));
      } finally { await p.close(); }
      return;
    }
    case "retry-job": { const p = provCtx(); try { log((await retryJob(p.control, "jk_provisioning", positional[0] ?? "")) ? "rescheduled" : "not found / not failed"); } finally { await p.close(); } return; }
    case "legacy-migrate": {
      const { legacyMigrate } = await import("../src/lib/server/tenancy/legacy");
      const step = positional[0] ?? "discover";
      const source = need("LEGACY_SOURCE_URL");
      const p = provCtx();
      try { log(JSON.stringify(await legacyMigrate(step as never, { source, prov: p, household: opt("household"), confirm: opt("confirm"), log }), null, 2)); }
      finally { await p.close(); }
      return;
    }
    case "adopt-ownership": {
      // P4.5-18: one-time, opt-in; protected databases (jk_dev) are refused by need() unless separately approved
      const admin = postgres(need("CONTROL_ADMIN_URL"), { max: 1, onnotice: () => {} });
      try { log(`moved ${await adoptOwnership(admin, log)} object(s) to jk_owner; nothing is owned by a superuser any more`); }
      finally { await admin.end(); }
      return;
    }
    case "service-privileges": {
      const mode = positional[0];
      if (mode !== "shared" && mode !== "database") { console.error("give: shared | database"); process.exit(2); }
      const admin = postgres(need("CONTROL_ADMIN_URL"), { max: 1, onnotice: () => {} });
      try { await applyServiceModePrivileges(admin, mode); log(`jk_service privileges set for ${mode} mode`); } finally { await admin.end(); }
      return;
    }
    case "cleanup-test": {
      const url = need("CONTROL_ADMIN_URL");
      const dropped = await dropTestTenants(url, opt("control") ?? "jk45_control_test", log);
      log(`dropped ${dropped.length} test household database(s)`);
      return;
    }
    default:
      log(`usage: npm run tenancy -- <command>
  new-key [--id v2]                 print a new credential-encryption key (store it outside the repository)
  roles [--provisioner jk_provisioner]   one-time: tenant group roles + provisioner login   (CONTROL_ADMIN_URL, PROVISIONER_PASSWORD)
  status                            registry states and open jobs                       (MAINTENANCE_DATABASE_URL)
  provision <household-id> | --pending                                                  (PROVISIONER_DATABASE_URL)
  migrate <household-id> | --all    apply pending household-schema migrations
  rotate <household-id>             rotate one household's database passwords
  rewrap                            re-encrypt stored credentials with the active key
  worker [--once]                   provisioning + device jobs + rollups + platform sync loop
  device-jobs | rollup [<id>] | sync [<id>] | backfill <id> [--hours 24] [--dry-run]
  retention <id> [--days 30] [--execute]     dry run unless --execute
  backup <id> [--out backups]       pg_dump of one household database (+ manifest)
  restore --file <archive> [--keep] | --replace <database-name>   verify (default) or replace
  legacy-migrate <discover|plan|provision|copy|validate|cutover|rollback> [--household <id>] [--confirm <text>]   (LEGACY_SOURCE_URL)
  adopt-ownership                   one-time: move control-plane objects to the non-superuser jk_owner (CONTROL_ADMIN_URL)
  service-privileges <shared|database>   jk_service grants on the control plane's household-data tables
  cleanup-test [--control jk45_control_test]  drop provable TEST household databases only
  retry-job <job-id>`);
      if (cmd) process.exitCode = 2;
  }
}

main().catch((e) => { console.error(`failed: ${(e as Error).message}`); process.exitCode = 1; });
