import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import type postgres from "postgres";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { hashPassword } from "../../src/lib/server/crypto";
import { harness } from "../tenancy/harness";
import { cpAdmin, credentials, tenantConn, tryConnect, closeFixtures } from "../tenancy/fixtures";

/* Phase 5.1: the running application in DATABASE tenancy mode, end to end in a browser. Throwaway harness
 * only (jk45_control_test + jk_tt_ household databases). The production build runs as the restricted web
 * login; provisioning runs through the operator CLI (`npm run tenancy -- worker --once`) with only the
 * provisioner and maintenance logins. Every value checked here is read back from the database it should be
 * in. No real device, push service or phone number is used. */

test.describe.configure({ mode: "serial" });
const h = harness!;
const PORT = 3246;
/** FINAL_SHOTS=1: documentation captures of the household-database states (synthetic test accounts). */
const SHOTS = "docs/reports/screenshots/final-software";
async function stateShot(page: import("@playwright/test").Page, name: string) {
  if (!process.env.FINAL_SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}
const BASE = `http://localhost:${PORT}`;
const tag = Date.now().toString(36);
let server: ChildProcess | null = null;
const PW = "goodpass9";
type Home = { email: string; hid: string; db: string };
const st = { email: `kavya.${tag}@t51.test` } as { email: string; a: Home; b: Home; c: Home; engineer: string; dev: { deviceId: string; secret: string }; alertId: string; cmdId: string };

const serverEnv = () => ({
  ...process.env, DATABASE_URL: h.appUrl, TENANCY_MODE: "database", TENANT_SECRET_KEYS: h.secretKeys,
  TENANT_DATABASE_HOST: h.server.host, TENANT_DATABASE_PORT: String(h.server.port), APP_URL: BASE, AUTH_MODE: "local", LOCAL_MAILBOX: "1",
  SESSION_SECRET: process.env.SESSION_SECRET ?? "e2e-tenancy-secret-e2e-tenancy-secret-0123",
});
/** One pass of the real operator worker (provisioning, device jobs, rollups, platform sync). */
function workerOnce(): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "tenancy", "--", "worker", "--once"], {
      shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PROVISIONER_DATABASE_URL: h.provisioner.url, MAINTENANCE_DATABASE_URL: h.workerUrl, TENANT_SECRET_KEYS: h.secretKeys,
        TENANT_DATABASE_HOST: h.server.host, TENANT_DATABASE_PORT: String(h.server.port), TENANCY_MODE: "database" },
    });
    let out = ""; p.stdout?.on("data", (d) => { out += String(d); }); p.stderr?.on("data", (d) => { out += String(d); });
    p.on("exit", (c) => (c === 0 ? resolve(out) : reject(new Error(`worker exited ${c}: ${out.slice(-800)}`))));
  });
}
const origin = { origin: BASE };

test.beforeAll(async () => {
  server = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "start", "-p", String(PORT)], { shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"], env: serverEnv() });
  // server output is kept for diagnosis (test-results is git-ignored); it contains no credentials
  fs.mkdirSync("test-results", { recursive: true });
  const log = fs.createWriteStream("test-results/tenancy-server.log");
  server.stdout?.pipe(log); server.stderr?.pipe(log);
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + "/auth/login")).ok) return; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  throw new Error("server did not start");
});
test.afterAll(async () => {
  if (server?.pid) { if (process.platform === "win32") spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" }); else server.kill(); }
  await new Promise((r) => setTimeout(r, 1500));
  await closeFixtures();
});


async function user(email: string, name: string, system = false) {
  const [u] = await cpAdmin()`insert into auth.users (email, email_confirmed_at) values (${email}, now()) returning id`;
  await cpAdmin()`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PW)})`;
  await cpAdmin()`update public.profiles set display_name = ${name}, system_role = ${system ? "system_admin" : "user"} where id = ${u!.id}`;
}
async function signIn(req: APIRequestContext, email: string) {
  expect((await req.post(BASE + "/api/auth/login", { data: { email, password: PW }, headers: origin })).ok()).toBeTruthy();
  for (const tour of ["home", "alerts", "history", "help", "profile", "practice", "manage", "plat_overview", "plat_health", "plat_devices"])
    await req.post(BASE + "/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: origin });
}
async function tenantOf(hid: string) {
  const [t] = await cpAdmin()`select database_name, status, schema_version, is_test from public.tenant_databases where household_id = ${hid}`;
  return t!;
}
/** Runs `q` in the household's own database with its runtime login acting as the household's service role,
 *  exactly as the application's server does (test-only access to read back what the app wrote). */
async function inTenant<T>(hid: string, q: (c: postgres.TransactionSql) => Promise<T>) {
  const t = await tenantOf(hid); const c = (await credentials(hid)).runtime;
  const conn = tenantConn(t.database_name as string, c.login, c.password);
  try { return await conn.begin(async (tx) => { await tx.unsafe("set local role jk_tenant_service"); return q(tx); }) as T; }
  finally { await conn.end({ timeout: 2 }); }
}
const telemetry = (seqs: number[], warning: boolean) => ({
  boot_id: `t51${tag}`, firmware_version: "1.1.0", uptime_ms: 600_000, sample_interval_ms: 2500, warming_up: false, local_warning: warning, software_simulation: false,
  baselines: { mq6: 239, mq2: 775 }, thresholds: { mq6: 339, mq2: 1007 }, valve: { reported: "open", mode: "simulated" },
  readings: seqs.map((q) => ({ seq: q, uptime_ms: 600_000 - (seqs.at(-1)! - q) * 2500, mq6: warning ? 420 : 238, mq2: 770, t: 27.1, h: 44.6, ir: false, mq6_valid: true, mq2_valid: true, dht_valid: true })),
});

test("register and create a household: an honest 'being set up' state until its own database exists, then onboarding continues", async ({ page }) => {
  await page.goto(BASE + "/auth/register");
  await page.getByRole("link", { name: /Register a new household/ }).click();
  await page.locator("#name").fill("Kavya (test)");
  await page.locator("#email").fill(st.email);
  await page.locator("#password").fill(PW);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/check-email/);
  await page.goto(BASE + "/dev/mailbox");
  await page.locator("article", { hasText: st.email }).getByRole("link").first().click();
  await expect(page.getByText("Your email is verified.")).toBeVisible();
  await page.waitForURL(/onboarding/);
  await page.locator("#name").fill("Kavya home (test)");
  await page.getByRole("button", { name: "Create household" }).click();
  // the household is registered in the control plane and its database is queued, not yet created
  const state = page.locator("[data-tenant-problem='preparing']");
  await expect(state).toBeVisible({ timeout: 15_000 });
  await expect(state.getByRole("heading", { name: "Your household is being set up" })).toBeVisible();
  await expect(state).toContainText("This is not an all-clear.");
  await expect(state.locator("a[href='tel:1906']")).toBeVisible();              // emergency guidance kept
  await expect(page.locator("[data-hero-state]")).toHaveCount(0);              // no monitoring status claimed
  await expect(page.locator("body")).not.toContainText("Monitoring active");
  const [r] = await cpAdmin()`select m.household_id from public.household_members m join auth.users u on u.id = m.user_id where u.email = ${st.email}`;
  const hid = r!.household_id as string;
  expect((await tenantOf(hid)).status).toBe("pending");
  const api = await page.request.get(BASE + "/api/household/status");
  expect(api.status()).toBe(503);
  expect(((await api.json()) as { error: { code: string } }).error.code).toBe("TENANT_NOT_READY");
  await page.goto(BASE + "/app");                                              // the household shell says the same, never crashes
  await expect(page.locator("[data-tenant-problem='preparing']")).toBeVisible();
  await stateShot(page, "60-database-mode-preparing-en-mobile");
  await page.goto(BASE + "/onboarding");
  // the operator's worker provisions it (non-superuser provisioner); the page refreshes itself
  await workerOnce();
  const t = await tenantOf(hid);
  expect(t).toMatchObject({ status: "ready", schema_version: 2, is_test: true });
  expect(t.database_name).toMatch(/^jk_tt_[0-9a-f]{16}$/);
  await expect(page.getByRole("button", { name: "Use a virtual device" })).toBeVisible({ timeout: 20_000 });
  // the database it created is bound to this household and no other
  expect(await inTenant(hid, async (c) => (await c`select household_id::text h, database_name d from jk_tenant.identity`)[0])).toEqual({ h: hid, d: t.database_name });
  st.a = { email: st.email, hid, db: t.database_name as string };
});

test("three households get three separate databases; household logins cannot reach each other or the control plane", async ({ playwright }) => {
  for (const k of ["b", "c"] as const) {
    const email = `${k}.${tag}@t51.test`;
    await user(email, `Household ${k.toUpperCase()} admin (test)`);
    const req = await playwright.request.newContext();
    await signIn(req, email);
    const res = await req.post(BASE + "/api/household", { data: { name: `Home ${k.toUpperCase()} (test)` }, headers: origin });
    expect(res.ok()).toBeTruthy();
    st[k] = { email, hid: ((await res.json()) as { data: { id: string } }).data.id, db: "" };
    await req.dispose();
  }
  await workerOnce();
  for (const k of ["b", "c"] as const) { const t = await tenantOf(st[k].hid); expect(t.status).toBe("ready"); st[k].db = t.database_name as string; }
  expect(new Set([st.a.db, st.b.db, st.c.db]).size).toBe(3);
  const ca = (await credentials(st.a.hid)).runtime, cb = (await credentials(st.b.hid)).runtime;
  expect(ca.login).not.toBe(cb.login);
  expect(await tryConnect(st.a.db, ca.login, ca.password)).toBe("OK");
  expect(await tryConnect(st.b.db, ca.login, ca.password)).not.toBe("OK");      // A's login -> B's database
  expect(await tryConnect(st.a.db, cb.login, cb.password)).not.toBe("OK");      // B's login -> A's database
  expect(await tryConnect("jk45_control_test", ca.login, ca.password)).not.toBe("OK");   // household login -> control plane
  const app = new URL(h.appUrl);
  expect(await tryConnect(st.a.db, decodeURIComponent(app.username), decodeURIComponent(app.password))).not.toBe("OK");   // web login -> a household database
});

test("a physical-type device: pairing, telemetry and an alert land in the household's own database only", async ({ playwright }) => {
  st.engineer = `engineer.${tag}@t51.test`;
  await user(st.engineer, "Platform engineer (test)", true);
  const eng = await playwright.request.newContext(); await signIn(eng, st.engineer);
  const prov = await eng.post(BASE + "/api/system/devices", { data: { name: "Lab unit (test)" }, headers: origin });
  expect(prov.ok()).toBeTruthy();
  const d = ((await prov.json()) as { data: { deviceId: string; secret: string; pairingCode: string } }).data;
  st.dev = d;
  const a = await playwright.request.newContext(); await signIn(a, st.a.email);
  expect((await a.post(BASE + "/api/household/devices/pair", { data: { code: d.pairingCode }, headers: origin })).ok()).toBeTruthy();
  const b = await playwright.request.newContext(); await signIn(b, st.b.email);
  expect((await b.post(BASE + "/api/household/devices/pair", { data: { code: d.pairingCode }, headers: origin })).ok()).toBeFalsy();   // already used
  await workerOnce();                                                          // device jobs (attach in the household database)
  const dev = await playwright.request.newContext({ extraHTTPHeaders: { authorization: `Bearer ${d.deviceId}.${d.secret}` } });
  const r1 = await dev.post(BASE + "/api/device/telemetry", { data: telemetry([1, 2, 3, 4], false) });
  expect(r1.ok(), await r1.text()).toBeTruthy();
  expect(((await r1.json()) as { data: { inserted: number; paired: boolean } }).data).toMatchObject({ inserted: 4, paired: true });
  const r2 = await dev.post(BASE + "/api/device/telemetry", { data: telemetry([5, 6], true) });   // the device reports a local warning
  expect(r2.ok()).toBeTruthy();
  const inA = await inTenant(st.a.hid, async (c) => (await c`select (select count(*)::int from public.sensor_readings where device_id = ${d.deviceId}) r,
    (select count(*)::int from public.alert_events where device_id = ${d.deviceId} and type = 'POSSIBLE_LEAK' and status = 'active' and not is_simulation) a`)[0]);
  expect(inA).toEqual({ r: 6, a: 1 });
  const inB = await inTenant(st.b.hid, async (c) => (await c`select (select count(*)::int from public.sensor_readings) r, (select count(*)::int from public.alert_events) a`)[0]);
  expect(inB).toEqual({ r: 0, a: 0 });
  const [cp] = await cpAdmin()`select (select count(*)::int from public.sensor_readings where device_id = ${d.deviceId}) r, (select count(*)::int from public.alert_events where device_id = ${d.deviceId}) a`;
  expect(cp).toEqual({ r: 0, a: 0 });                                          // nothing in the control plane's copies
  st.alertId = await inTenant(st.a.hid, async (c) => (await c`select id::text from public.alert_events where device_id = ${d.deviceId} and status = 'active'`)[0]!.id as string);
  await Promise.all([eng.dispose(), a.dispose(), b.dispose(), dev.dispose()]);
});

test("emergency screen, family response and shut-off request in database mode; another household sees none of it", async ({ page, playwright }) => {
  await page.goto(BASE + "/auth/login");
  await signIn(page.request, st.a.email);
  await page.request.patch(BASE + "/api/me", { data: { locale: "en" }, headers: origin });
  await page.goto(BASE + "/app");
  const dlg = page.locator("[data-emergency-open='true']");
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg).toHaveAttribute("data-practice", "false");
  await dlg.locator("[data-response='outside']").click();
  await expect(dlg.getByText("Your status: Outside / away (self-reported)")).toBeVisible();
  await dlg.getByRole("button", { name: "YES, SHUT OFF GAS" }).click();
  await expect(dlg.getByTestId("command-stage")).toBeVisible({ timeout: 15_000 });
  const rows = await inTenant(st.a.hid, async (c) => (await c`select (select array_agg(status)::text from public.incident_responses where alert_id = ${st.alertId}) r,
    (select id::text from public.device_commands where device_id = ${st.dev.deviceId} order by requested_at desc limit 1) cmd`)[0]);
  expect(rows!.r).toBe("{outside}");
  st.cmdId = rows!.cmd as string;
  expect(st.cmdId).toBeTruthy();
  const [cp] = await cpAdmin()`select (select count(*)::int from public.incident_responses where alert_id = ${st.alertId}) r, (select count(*)::int from public.device_commands where device_id = ${st.dev.deviceId}) c`;
  expect(cp).toEqual({ r: 0, c: 0 });
  // the device fetches and acknowledges it; the screen reports the device's report, not a verified closure
  const dev = await playwright.request.newContext({ extraHTTPHeaders: { authorization: `Bearer ${st.dev.deviceId}.${st.dev.secret}` } });
  const list = (await (await dev.get(BASE + "/api/device/commands")).json()) as { data: { commands: { id: string; nonce: string }[] } };
  const cmd = list.data.commands.find((c) => c.id === st.cmdId)!;
  expect(cmd).toBeTruthy();
  const ack = await dev.post(BASE + "/api/device/commands/ack", { data: { command_id: cmd.id, nonce: cmd.nonce, result: "executed", relay_state: true, valve_mode: "simulated" } });
  expect(((await ack.json()) as { data: { accepted: boolean } }).data.accepted).toBe(true);
  await expect(dlg).toContainText("The device reported that it carried out the request", { timeout: 20_000 });
  await expect(dlg).toContainText("A device report does not prove the gas is physically off.");
  await expect(dlg).not.toContainText(/verified/i);                            // no claim of a verified closure
  await dev.dispose();
  // household B, signed in, cannot read A's incident by id
  const b = await playwright.request.newContext(); await signIn(b, st.b.email);
  expect((await b.get(BASE + `/api/alerts/${st.alertId}`)).status()).toBe(404);
  expect((await b.post(BASE + `/api/alerts/${st.alertId}/respond`, { data: { status: "acknowledged" }, headers: origin })).ok()).toBeFalsy();
  await b.dispose();
});

test("system health shows the household databases in database mode: states, pools and references only, no household names or emails (Phase 5.1, scenario G-11)", async ({ page }) => {
  await page.goto(BASE + "/auth/login");
  await signIn(page.request, st.engineer);
  await page.request.patch(BASE + "/api/me", { data: { locale: "en" }, headers: origin });
  await page.setViewportSize({ width: 1280, height: 900 });
  const r = await page.goto(BASE + "/system/health");
  expect(r?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Household databases", exact: true })).toBeVisible({ timeout: 20_000 });
  const table = page.getByRole("region", { name: "Households (reference only)" });
  await expect(table).toBeVisible();
  expect(await table.locator("tbody tr").count()).toBeGreaterThanOrEqual(3);
  await expect(table.getByText("Ready").first()).toBeVisible();
  const text = (await page.locator("main").innerText());
  for (const leak of [st.email, st.a.email, st.b.email, st.c.email, "Home B (test)", "Home C (test)"]) expect(text, leak).not.toContain(leak);
  await stateShot(page, "62-system-health-household-databases-en-mobile");
  // the platform report states the mode this server runs
  await page.goto(BASE + "/platform-report?range=7d");
  await expect(page.locator("[data-report-sheet]")).toContainText("Tenancy mode on this server: one database per household.");
});

test("a household database awaiting an upgrade is shown honestly and nothing else is read", async ({ page }) => {
  await page.goto(BASE + "/auth/login");
  await signIn(page.request, st.c.email);
  await cpAdmin()`update public.tenant_databases set status = 'upgrade_required' where household_id = ${st.c.hid}`;
  try {
    await page.goto(BASE + "/app");
    await expect(page.locator("[data-tenant-problem='upgrade']")).toBeVisible();
    await expect(page.locator("[data-hero-state]")).toHaveCount(0);
    const api = await page.request.get(BASE + "/api/household/status");
    expect(((await api.json()) as { error: { code: string } }).error.code).toBe("TENANT_UPGRADE_REQUIRED");
    await stateShot(page, "61-database-mode-upgrade-required-en-mobile");
    // every household page shows the same state; none crashes or shows another household's data
    for (const path of ["/app/alerts", "/app/history", "/app/help", "/app/practice", "/app/profile", "/app/manage", "/app/manage/family",
      "/app/manage/device", "/app/manage/analytics?range=7d", "/app/manage/activity", "/app/manage/reports", `/app/alerts/${st.alertId}`]) {
      await page.goto(BASE + path);
      await expect(page.locator("[data-tenant-problem='upgrade']"), path).toBeVisible();
      await expect(page.getByText("Application error"), path).toHaveCount(0);
      await expect(page.locator("body"), path).not.toContainText("Monitoring active");
    }
    const print = await page.goto(BASE + "/print/household-report?range=7d");
    expect(print!.status(), "print report").toBeLessThan(500);
    await expect(page.locator("[data-tenant-problem='upgrade']")).toBeVisible();
    for (const loc of ["kn", "hi"]) {                                           // translated, not raw keys
      await page.request.patch(BASE + "/api/me", { data: { locale: loc }, headers: origin });
      await page.goto(BASE + "/app");
      await expect(page.locator("[data-tenant-problem='upgrade'] h1")).not.toContainText("p51.");
      await stateShot(page, `61-database-mode-upgrade-required-${loc}-mobile`);
    }
  } finally {
    await cpAdmin()`update public.tenant_databases set status = 'ready' where household_id = ${st.c.hid}`;
  }
});
