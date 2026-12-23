/* Phase 4.5 screenshots and A4 output in DATABASE tenancy mode (Section 11 of the Phase 4.5 brief).
 *
 *   node --import ./scripts/no-server-only.mjs --import tsx scripts/screenshots-tenancy.ts
 *
 * Starts the production build (`next start`, run `npm run build` first) as the restricted web login of
 * the throwaway tenancy harness (control plane jk45_control_test, household databases jk_tt_…), in
 * TENANCY_MODE=database, with fictional demonstration households only. Writes PNG/PDF files to
 * docs/reports/screenshots/phase-4-5/ and a JSON log of what was checked. Removes the test databases and
 * disables the test logins at the end. Never touches jk_dev. Run it ALONE (no other browser suite). */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium, type Page } from "@playwright/test";
import postgres from "postgres";
import setup from "../tests/tenancy/global-setup";

const OUT = path.join(process.cwd(), "docs/reports/screenshots/phase-4-5");
const PORT = 3245;
const BASE = `http://localhost:${PORT}`;
const PW = "Demo-only-password-45!";
const log: Record<string, unknown> = { checks: [] as string[] };
const check = (s: string) => { (log.checks as string[]).push(s); console.log(`  ✓ ${s}`); };
const fail = (s: string) => { throw new Error(`CHECK FAILED: ${s}`); };

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const teardown = await setup();
  if (!teardown) throw new Error("TEST_DATABASE_URL is not set");
  let server: ReturnType<typeof spawn> | null = null;
  const closers: (() => Promise<unknown>)[] = [];
  const browser = await chromium.launch();
  try {
    // re-read the harness setup() just wrote, before fixtures (which capture it) are imported
    const { reloadHarness, applyHarnessEnv } = await import("../tests/tenancy/harness");
    const harness = reloadHarness();
    applyHarnessEnv(harness);
    const fx = await import("../tests/tenancy/fixtures");
    const { provisionTenant } = await import("../src/lib/server/tenancy/provision");
    const mt = await import("../src/lib/server/tenancy/maintenance");
    const { TenantPoolManager } = await import("../src/lib/server/tenancy/pools");
    const { hashPassword } = await import("../src/lib/server/crypto");
    const admin = fx.cpAdmin();
    const worker = postgres(harness.workerUrl, { max: 2, onnotice: () => {} });
    const maint = { control: worker, server: harness.server, pools: new TenantPoolManager(), env: { ...process.env, TENANT_SECRET_KEYS: harness.secretKeys }, owner: "shots" };
    closers.push(() => worker.end({ timeout: 2 }), () => maint.pools.shutdown(), () => fx.closeFixtures());

    // ---- fictional people and households (demonstration data only)
    async function person(name: string, mail: string, sys = false) {
      const [u] = await admin`insert into auth.users (email, email_confirmed_at) values (${mail}, now()) returning id`;
      await admin`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PW)})`;
      await admin`update public.profiles set display_name = ${name}, system_role = ${sys ? "system_admin" : "user"} where id = ${u!.id}`;
      return u!.id as string;
    }
    async function household(adminId: string, name: string) {
      const [r] = await fx.asCp(adminId, (tx) => tx`select public.create_household(${name}) as id`);
      await admin`update public.households set is_demonstration = true where id = ${r!.id}`.catch(() => {});
      return r!.id as string;
    }
    const stamp = Date.now().toString(36);
    await person("Platform engineer (demo)", `engineer.${stamp}@demo.t45.local`, true);
    const kul = await person("Neha Kulkarni (demo)", `neha.${stamp}@demo.t45.local`);
    const rao = await person("Arun Rao (demo)", `arun.${stamp}@demo.t45.local`);
    const das = await person("Meera Das (demo)", `meera.${stamp}@demo.t45.local`);
    const pen = await person("Imran Khan (demo)", `imran.${stamp}@demo.t45.local`);
    const hKul = await household(kul, "Kulkarni family (demonstration)");
    const hRao = await household(rao, "Rao family (demonstration)");
    const hDas = await household(das, "Das family (demonstration)");
    const hPen = await household(pen, "Khan family (demonstration)");          // left pending: "provisioning in progress"
    const dbKul = (await provisionTenant(fx.provisionCtx(), hKul)).database;
    const dbRao = (await provisionTenant(fx.provisionCtx(), hRao)).database;
    await provisionTenant(fx.provisionCtx(), hDas);
    check("3 household databases provisioned by the non-superuser provisioner; 1 left pending");

    // a paired physical device with 2 days of synthetic readings in the Kulkarni household database
    const [dv] = await admin`insert into public.devices (serial, household_id, kind, state, name, paired_at) values ('JK-DEMO45K1', ${hKul}, 'physical', 'active', 'Kitchen sensor (demo)', now() - interval '3 days')
      returning id, assignment_generation g`;
    const c = await fx.credentials(hKul);
    const conn = fx.tenantConn(dbKul, c.runtime.login, c.runtime.password);
    try {
      await conn.begin(async (tx) => {
        await tx.unsafe("set local role jk_tenant_service");
        await tx`select jk_tenant.attach_device(${dv!.id}::uuid, 'JK-DEMO45K1', 'physical', 'Kitchen sensor (demo)', 'fw-demo', false, now() - interval '3 days', ${dv!.g})`;
        await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, temperature_celsius, humidity_percent, sensor_uptime_s, assignment_generation)
          select ${hKul}, ${dv!.id}, 'demo', i, date_trunc('hour', now()) - interval '2 days' + make_interval(secs => i * 30), 240 + (i % 13), 770 + (i % 7), 27.0 + (i % 4) * 0.5, 46.0, i, ${dv!.g}
            from generate_series(0, 2 * 2880 - 1) i`;
      });
    } finally { await conn.end(); }
    await mt.maintenancePass(maint, { only: [hKul, hRao, hDas], rollup: true, sync: true });
    // Das: recoverable maintenance failure (recorded as the worker records it); Rao: stale synchronisation
    await admin`update public.tenant_maintenance set consecutive_failures = 2, last_error_code = 'TENANT_UNAVAILABLE', next_attempt_at = now() + interval '2 minutes' where household_id = ${hDas}`;
    await admin`update public.platform_tenant_snapshots set synced_at = now() - interval '5 hours' where household_id = ${hRao}`;
    check("Kulkarni household: 5,760 synthetic readings, rolled up and synchronised; Das: recorded failure; Rao: stale sync");

    // ---- production server in database mode, as the restricted web login
    server = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "start", "-p", String(PORT)], {
      shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DATABASE_URL: harness.appUrl, TENANCY_MODE: "database", TENANT_SECRET_KEYS: harness.secretKeys,
        TENANT_DATABASE_HOST: harness.server.host, TENANT_DATABASE_PORT: String(harness.server.port), APP_URL: BASE, AUTH_MODE: "local", LOCAL_MAILBOX: "1" },
    });
    let serverErr = "";
    server.stderr?.on("data", (d) => { serverErr += String(d); });
    for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + "/auth/login")).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    async function login(p: Page, mail: string, locale = "en", largeText = false) {
      await p.goto(BASE + "/auth/login");
      const r = await p.request.post(BASE + "/api/auth/login", { data: { email: mail, password: PW }, headers: { origin: BASE } });
      if (!r.ok()) fail(`login ${r.status()}`);
      for (const tour of ["plat_overview", "plat_households", "plat_devices", "plat_analytics", "plat_notifications", "plat_research", "plat_health", "plat_reports", "home", "manage", "analytics", "device", "family", "alerts", "history", "help", "profile", "reports"])
        await p.request.post(BASE + "/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin: BASE } });
      await p.request.patch(BASE + "/api/me", { data: { locale, largeText }, headers: { origin: BASE } });
    }
    const shot = async (p: Page, name: string, full = true) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full }); check(`screenshot ${name}.png`); };
    const noSecrets = async (p: Page, label: string) => {
      const html = await p.content();
      for (const s of [dbKul, dbRao, c.runtime.login, c.runtime.password, c.maintenance.password, harness.provisioner.password, "postgres://"])
        if (html.includes(s)) fail(`${label}: page contains a database name, login, password or connection string`);
      check(`${label}: no database name, login, password or connection string in the page`);
    };

    // system administrator: infrastructure section, desktop and phone, three languages, larger text
    await login(page, `engineer.${stamp}@demo.t45.local`);
    const api = await page.request.get(BASE + "/api/system/tenancy");
    if (!api.ok()) fail(`/api/system/tenancy ${api.status()}`);
    const inf = await api.json() as { mode?: string; data?: { mode?: string } };
    log.tenancyApi = inf;
    await page.goto(BASE + "/system/health");
    await page.locator("#tenancy").waitFor();
    await noSecrets(page, "system health (database mode)");
    await shot(page, "system-health-tenancy-desktop-en");
    await page.locator("#tenancy").screenshot({ path: path.join(OUT, "tenant-infrastructure-section-en.png") });
    check("screenshot tenant-infrastructure-section-en.png");
    await page.goto(BASE + "/system");
    await shot(page, "overview-desktop-en");
    await page.goto(BASE + "/system/devices");
    await shot(page, "devices-provenance-desktop-en");
    await page.goto(BASE + "/system/households");
    await noSecrets(page, "households list");
    await shot(page, "households-registry-desktop-en");
    // tutorial step 4 (household databases)
    await page.goto(BASE + "/system/health");
    await page.getByRole("button", { name: "Show me around" }).first().click();
    for (let i = 0; i < 3; i++) await page.locator(".driver-popover-next-btn").click();
    await page.locator(".driver-popover-title", { hasText: "Household databases" }).waitFor();
    await shot(page, "tutorial-health-household-databases-en", false);
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 390, height: 844 });
    for (const loc of ["en", "kn", "hi"]) {
      await page.request.patch(BASE + "/api/me", { data: { locale: loc, largeText: false }, headers: { origin: BASE } });
      await page.goto(BASE + "/system/health");
      await page.locator("#tenancy").waitFor();
      await shot(page, `system-health-tenancy-mobile-${loc}`);
      await page.goto(BASE + "/system");
      await shot(page, `overview-mobile-${loc}`, false);
    }
    await page.request.patch(BASE + "/api/me", { data: { locale: "en", largeText: true }, headers: { origin: BASE } });
    await page.goto(BASE + "/system/health");
    await shot(page, "system-health-mobile-larger-text-en", false);
    await page.request.patch(BASE + "/api/me", { data: { locale: "en", largeText: false }, headers: { origin: BASE } });

    // platform A4 report (database mode)
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(BASE + "/platform-report?range=7d");
    await page.emulateMedia({ media: "print" });
    await page.pdf({ path: path.join(OUT, "platform-report-a4-en.pdf"), format: "A4", preferCSSPageSize: true, printBackground: true });
    check("platform-report-a4-en.pdf");
    await page.emulateMedia({ media: "screen" });

    // household administrator: dashboard and analytics served from the household's own database
    const hp = await ctx.newPage();
    await login(hp, `neha.${stamp}@demo.t45.local`);
    await hp.goto(BASE + "/app");
    await shot(hp, "household-home-tenant-ready-desktop-en");
    await hp.goto(BASE + "/app/manage/analytics?range=7d");
    await noSecrets(hp, "household analytics");
    await shot(hp, "household-analytics-from-household-database-en");
    for (const loc of ["en", "kn", "hi"]) {
      await hp.request.patch(BASE + "/api/me", { data: { locale: loc, largeText: false }, headers: { origin: BASE } });
      await hp.goto(BASE + "/print/household-report?range=7d");
      await hp.emulateMedia({ media: "print" });
      await hp.pdf({ path: path.join(OUT, `household-report-a4-${loc}.pdf`), format: "A4", preferCSSPageSize: true, printBackground: true });
      await hp.emulateMedia({ media: "screen" });
      check(`household-report-a4-${loc}.pdf`);
    }
    // the household's database becomes unavailable: the household sees the fail-closed state
    await admin`update public.tenant_databases set status = 'failed', last_error_code = 'TENANT_UNAVAILABLE' where household_id = ${hKul}`;
    await hp.request.patch(BASE + "/api/me", { data: { locale: "en", largeText: false }, headers: { origin: BASE } });
    const st = await hp.request.get(BASE + "/api/household/status");
    log.unavailableStatusCode = st.status();
    await hp.goto(BASE + "/app");
    await shot(hp, "household-tenant-unavailable-en", false);
    await admin`update public.tenant_databases set status = 'ready', last_error_code = null where household_id = ${hKul}`;
    // the platform also lists the pending (in progress) and failed households
    await page.goto(BASE + "/system/health");
    await page.locator("#tenancy").screenshot({ path: path.join(OUT, "tenant-infrastructure-states-en.png") });
    check("screenshot tenant-infrastructure-states-en.png");

    log.consoleErrors = errors;
    log.serverStderrTail = serverErr.split("\n").filter((l) => /error/i.test(l)).slice(-10);
    log.households = { ready: 3, pending: 1, hPen: Boolean(hPen) };
  } finally {
    fs.writeFileSync(path.join(OUT, "capture-log.json"), JSON.stringify(log, null, 2));
    await browser.close();
    if (server?.pid) {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
      else server.kill();
    }
    await new Promise((r) => setTimeout(r, 1500));
    for (const close of closers) await close().catch(() => {});
    await teardown();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => process.exit());
