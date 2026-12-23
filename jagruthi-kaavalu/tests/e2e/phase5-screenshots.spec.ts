import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { hashPassword } from "../../src/lib/server/crypto";
import { PASSWORD, streamSettled } from "./helpers";

/* Phase 5 documentation screenshots (SHOTS=1 only). Every state is a SYNTHETIC fixture created here in the
 * isolated jk_e2e database: fictional names marked "(synthetic)", a fictional household, no real device,
 * no credentials or device secrets on screen, no notification is sent and no permission prompt is
 * accepted on a real service. A visible "Synthetic demonstration" label is injected on every capture. */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture documentation screenshots");
test.describe.configure({ timeout: 900_000 });
test.use({ deviceScaleFactor: 1 });
const OUT = "docs/reports/screenshots/phase-5";
const sql = postgres(process.env.E2E_DATABASE_URL ?? "", { onnotice: () => {}, max: 2 });
const tag = Date.now().toString(36);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
test.afterAll(async () => { await sql.end(); });

type Fx = { hid: string; admin: string; member: string; dev: string | null; vdev: string; adminEmail: string; memberEmail: string };
async function makeUser(email: string, name: string) {
  const [u] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${email}, now(), ${sql.json({ full_name: name })}) returning id`;
  await sql`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PASSWORD)})`;
  await sql`update public.profiles set display_name = ${name} where id = ${u!.id}`;
  return u!.id as string;
}
async function household(key: string, withDevice = true): Promise<Fx> {
  const adminEmail = `asha.${key}.${tag}@p5shots.test`, memberEmail = `ravi.${key}.${tag}@p5shots.test`;
  const admin = await makeUser(adminEmail, "Asha (synthetic)"), member = await makeUser(memberEmail, "Ravi (synthetic)");
  const meena = await makeUser(`meena.${key}.${tag}@p5shots.test`, "Meena (synthetic)");
  const [h] = await sql`insert into public.households (name, created_by, is_demonstration) values ('Synthetic Home (demonstration)', ${admin}, true) returning id`;
  await sql`insert into public.household_members (household_id, user_id, role) values (${h!.id}, ${admin}, 'admin'), (${h!.id}, ${member}, 'member'), (${h!.id}, ${meena}, 'member')`;
  let dev: string | null = null;
  if (withDevice) {
    const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at, name, firmware_version)
      values (${"JK-D" + randomBytes(3).toString("hex").toUpperCase()}, 'physical', ${h!.id}, 'active', now(), now(), 'Kitchen sensor (synthetic)', '1.0.0') returning id`;
    dev = d!.id as string;
    await sql`insert into public.device_credentials (device_id, secret_hash) values (${dev}, ${sha(randomBytes(16).toString("hex"))})`;
    await sql`insert into public.device_status (device_id, household_id, valve_reported, valve_mode, mq6_valid, mq2_valid, warming_up)
      values (${dev}, ${h!.id}, 'open', 'simulated', true, true, false)`;
    // one synthetic reading so "last valid gas reading" has a time (raw ADC only; no concentration is shown)
    await sql`insert into public.sensor_readings (device_id, household_id, sampled_at, sequence_number, boot_id, mq6_adc, mq2_adc, temperature_celsius, humidity_percent, mq6_valid, mq2_valid)
      values (${dev}, ${h!.id}, now() - interval '20 seconds', 1, 'shots', 240, 776, 27.1, 44.6, true, true)`;
  }
  if (!withDevice) return { hid: h!.id, admin, member, dev: null, vdev: "", adminEmail, memberEmail };   // "no device paired"
  const [v] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, name) values (${"JK-V" + randomBytes(3).toString("hex").toUpperCase()}, 'virtual', ${h!.id}, 'active', now(), 'Practice device') returning id`;
  await sql`insert into public.device_status (device_id, household_id) values (${v!.id}, ${h!.id})`;
  return { hid: h!.id, admin, member, dev, vdev: v!.id, adminEmail, memberEmail };
}
async function signIn(page: Page, email: string, locale = "en", largeText = false) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    document.addEventListener("click", (e) => { if ((e.target as Element | null)?.closest?.("a[href^='tel:']")) e.preventDefault(); }, true);
  });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "alerts", "history", "help", "profile", "practice", "manage"]) await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  await page.request.patch("/api/me", { data: { locale, largeText, reducedMotion: true }, headers: { origin } });
}
async function shot(page: Page, name: string, full = true) {
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0);
  await page.evaluate((full) => {
    // Full-page captures paint fixed elements at their viewport position, i.e. mid-page. Pin the bottom
    // navigation to the end of the document instead, which is where it is seen after scrolling down.
    document.getElementById("jk-shot-css")?.remove();
    if (full) {
      const nav = document.querySelector("nav.bottom-nav");
      const bottomBar = !!nav && nav.getBoundingClientRect().top > window.innerHeight / 2;   // phones; not the desktop sidebar
      const st = document.createElement("style"); st.id = "jk-shot-css";
      st.textContent = (bottomBar ? "html,body{position:relative} nav.bottom-nav{position:absolute!important;bottom:0!important;top:auto!important} " : "")
        + "#jk-synthetic-label{position:static!important;display:block;text-align:center;border-radius:0!important;opacity:1!important}";
      document.head.appendChild(st);
    }
    if (document.getElementById("jk-synthetic-label")) return;
    const d = document.createElement("div");
    d.id = "jk-synthetic-label";
    d.textContent = "Synthetic demonstration";
    d.setAttribute("style", "position:fixed;right:8px;bottom:8px;z-index:99999;background:#1f2937;color:#fff;font:600 12px system-ui;padding:4px 8px;border-radius:6px;opacity:.9");
    document.body.prepend(d);
  }, full);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
}
/** Scrolls a section to the top of the viewport, below the sticky header. */
const toSection = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => { el.scrollIntoView({ block: "start" }); window.scrollBy(0, -96); });
const fresh = (dev: string) => sql`update public.devices set last_seen_at = now() where id = ${dev}`;
const leak = async (f: Fx, sim = false) => (await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation)
  values (${f.hid}, ${sim ? f.vdev : f.dev}, 'POSSIBLE_LEAK', 'critical', ${sim}) returning id`)[0]!.id as string;
const resolve = (f: Fx) => sql`update public.alert_events set status = 'resolved', resolved_at = now() where household_id = ${f.hid} and status = 'active'`;
async function command(f: Fx, alertId: string, status: "QUEUED" | "FAILED" | "EXECUTED") {
  const [c] = await sql`insert into public.device_commands (household_id, device_id, alert_id, is_simulation, idempotency_key, expires_at, status, nonce, requested_by)
    values (${f.hid}, ${f.dev}, ${alertId}, false, ${"shot-" + randomBytes(4).toString("hex")}, now() + interval '10 minutes', 'REQUESTED', ${randomBytes(16).toString("hex")}, ${f.admin}) returning id`;
  const path = status === "QUEUED" ? ["AUTHORIZED", "QUEUED"] : status === "FAILED" ? ["AUTHORIZED", "QUEUED", "DELIVERED", "FAILED"] : ["AUTHORIZED", "QUEUED", "DELIVERED", "EXECUTED"];
  for (const s of path) {
    await sql`update public.device_commands set status = ${s},
      delivered_at = case when ${s} = 'DELIVERED' then now() else delivered_at end,
      executed_at = case when ${s} = 'EXECUTED' then now() else executed_at end,
      finished_at = case when ${s} in ('FAILED', 'EXECUTED') then now() else finished_at end,
      failure_reason = case when ${s} = 'FAILED' then 'valve_driver_error' else failure_reason end where id = ${c!.id}`;
  }
  if (status === "EXECUTED") await sql`update public.device_status set valve_reported = 'closed' where device_id = ${f.dev}`;
}
const fresh2 = async (ctx: BrowserContext) => ctx.clearCookies();

test("capture", async ({ page, context, browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const A = await household("a");
  const dev = A.dev!;

  // ---------------- Home states
  await signIn(page, A.adminEmail);
  await fresh(dev); await page.goto("/app"); await streamSettled(page); await shot(page, "home-01-monitoring-active");
  await sql`update public.device_status set mq6_valid = null, mq2_valid = null where device_id = ${dev}`; await fresh(dev);
  await page.goto("/app"); await streamSettled(page); await shot(page, "home-02-monitoring-unavailable");
  await sql`update public.device_status set mq6_valid = false, mq2_valid = true where device_id = ${dev}`; await fresh(dev);
  await page.goto("/app"); await streamSettled(page); await shot(page, "home-03-sensor-fault");
  await sql`update public.device_status set mq6_valid = true, mq2_valid = true where device_id = ${dev}`;
  await sql`update public.devices set last_seen_at = now() - interval '3 hours' where id = ${dev}`;
  await page.goto("/app"); await streamSettled(page); await shot(page, "home-04-device-disconnected");
  const N = await household("n", false);
  const p2 = await browser.newPage(); await signIn(p2, N.adminEmail); await p2.goto("/app"); await streamSettled(p2); await shot(p2, "home-05-no-device-paired");
  await p2.goto("/app/history"); await streamSettled(p2); await shot(p2, "history-02-empty-state"); await p2.close();

  // ---------------- Emergency interface
  await fresh(dev);
  const w = (await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${A.hid}, ${dev}, 'SENSOR_FAULT', 'warning', false) returning id`)[0]!.id as string;
  await page.goto(`/app/alerts/${w}`); await streamSettled(page); await shot(page, "emergency-01-recorded-warning");
  await resolve(A);
  await fresh(dev);
  const g = await leak(A);
  await page.goto("/app"); await streamSettled(page); await expect(page.locator("[data-emergency-open='true']")).toBeVisible({ timeout: 15_000 });
  await shot(page, "emergency-02-urgent-incident-synthetic", false);
  await page.keyboard.press("Escape"); await shot(page, "home-06-urgent-state-synthetic");
  await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: A.member })}, false)`;
  await sql.begin(async (tx) => { await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: A.member })}, true)`; await tx.unsafe("set local role authenticated"); await tx`select public.record_incident_response(${g}, 'outside')`; });
  await page.goto("/app"); await streamSettled(page); await expect(page.locator("[data-emergency-open='true']")).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-emergency-open='true'] [data-response='acknowledged']").click();
  await page.locator("[data-emergency-open='true'] #em-fam").scrollIntoViewIfNeeded();
  await shot(page, "emergency-03-acknowledgement", false);
  await page.goto(`/app/alerts/${g}`); await streamSettled(page); await expect(page.locator("[data-emergency-open=\'true\']")).toBeVisible({ timeout: 15_000 }); await page.keyboard.press("Escape"); await shot(page, "emergency-04-family-coordination");
  await command(A, g, "QUEUED"); await fresh(dev);
  await page.goto("/app"); await streamSettled(page); await expect(page.locator("[data-emergency-open='true']")).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-emergency-open='true'] [data-testid='command-stage']").scrollIntoViewIfNeeded(); await shot(page, "emergency-05-shutoff-pending", false);
  await sql`delete from public.device_commands where household_id = ${A.hid}`;
  await command(A, g, "FAILED"); await fresh(dev);
  await page.goto("/app"); await streamSettled(page); await page.locator("[data-emergency-open='true'] [data-testid='command-stage']").scrollIntoViewIfNeeded(); await shot(page, "emergency-06-shutoff-failed", false);
  await sql`delete from public.device_commands where household_id = ${A.hid}`;
  await command(A, g, "EXECUTED"); await fresh(dev);
  await page.goto("/app"); await streamSettled(page); await page.locator("[data-emergency-open='true'] [data-testid='command-stage']").scrollIntoViewIfNeeded(); await shot(page, "emergency-07-device-reported-unverified", false);
  await page.keyboard.press("Escape");
  await page.goto("/app/alerts"); await streamSettled(page); await page.keyboard.press("Escape"); await shot(page, "notifications-05-in-app-alert-centre");
  await page.goto(`/app/alerts/${g}`); await streamSettled(page); await expect(page.locator("[data-emergency-open=\'true\']")).toBeVisible({ timeout: 15_000 }); await page.keyboard.press("Escape"); await shot(page, "history-01-incident-timeline");
  await resolve(A); await sql`update public.device_status set valve_reported = 'open' where device_id = ${dev}`;
  await sql`delete from public.device_commands where household_id = ${A.hid}`;

  // ---------------- History
  await leak(A, true); await resolve(A);
  await page.goto("/app/history?range=month&src=practice"); await streamSettled(page); await shot(page, "history-03-practice-history");
  await page.goto("/app/history?range=month&src=real"); await streamSettled(page); await shot(page, "history-04-physical-type-demonstration-history");

  // ---------------- Notifications (no real push service is contacted)
  await page.goto("/app/profile#notif-h"); await streamSettled(page); await shot(page, "notifications-01-unconfigured-or-default");
  await context.grantPermissions(["notifications"]);
  await page.goto("/app/profile"); await streamSettled(page); await toSection(page, "[data-testid='notification-settings']"); await shot(page, "notifications-02-permission-granted", false);
  await sql`insert into public.notification_subscriptions (user_id, endpoint, p256dh, auth_key, last_success_at) values (${A.admin}, ${"https://fcm.googleapis.com/fcm/send/synthetic-" + tag}, 'synthetic', 'synthetic', now() - interval '5 minutes')`;
  await page.goto("/app/profile"); await streamSettled(page); await toSection(page, "[data-testid='notification-settings']"); await shot(page, "notifications-04-subscription-on-account", false);
  await context.clearPermissions();
  const denied = await context.newPage();
  await denied.addInitScript(() => { Object.defineProperty(Notification, "permission", { get: () => "denied" }); });
  await denied.goto("/app/profile"); await streamSettled(denied); await toSection(denied, "[data-testid='notification-settings']"); await shot(denied, "notifications-03-permission-denied-simulated", false); await denied.close();

  // ---------------- Safety & Help, practice
  await page.goto("/app/help"); await streamSettled(page); await shot(page, "help-01-emergency-guidance");
  await toSection(page, "#checklist-h"); await page.locator("[data-check='contacts'] [role='checkbox']").click();
  await shot(page, "help-05-preparedness-checklist", false);
  await page.goto("/app/practice"); await streamSettled(page); await shot(page, "help-02-practice-selection");
  await page.locator("[data-scenario='shutoff_failed']").first().click(); await shot(page, "help-03-practice-steps", false);
  await page.getByRole("button", { name: "Next" }).click(); await page.locator("[data-option='a']").click(); await shot(page, "help-03b-practice-feedback", false);
  await page.getByRole("button", { name: "Next" }).click(); await page.getByRole("button", { name: "Finish" }).click(); await shot(page, "help-04-practice-completion", false);
  for (const l of ["en", "kn", "hi"]) {
    await context.addCookies([{ name: "jk_locale", value: l, url: new URL(page.url()).origin }]);
    await page.goto("/offline"); await streamSettled(page); await shot(page, `help-06-offline-guidance-${l}`);
  }

  // ---------------- Profile
  await page.goto("/app/profile"); await streamSettled(page); await shot(page, "profile-01-full");
  await toSection(page, "#lang-h"); await shot(page, "profile-02-language", false);
  await toSection(page, "#a11y-h"); await shot(page, "profile-03-accessibility", false);
  const sec = page.locator("#sec-h, [aria-labelledby='sec-h']");
  if (await sec.count()) { await toSection(page, "#sec-h, [aria-labelledby='sec-h']"); await shot(page, "profile-04-security", false); }
  await toSection(page, "#install-h"); await shot(page, "profile-05-installation-guidance", false);
  await page.goto("/app/manage"); await streamSettled(page); await toSection(page, "[data-testid='admin-readiness']"); await shot(page, "admin-01-household-readiness", false);

  // ---------------- Responsive and language variations
  for (const [name, w2, h2] of [["mobile-360", 360, 780], ["tablet-768", 768, 1024], ["desktop-1440", 1440, 900]] as const) {
    await page.setViewportSize({ width: w2, height: h2 }); await fresh(dev); await page.goto("/app"); await streamSettled(page); await shot(page, `responsive-${name}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const l of ["kn", "hi"]) {
    await page.request.patch("/api/me", { data: { locale: l }, headers: { origin: new URL(page.url()).origin } });
    await fresh(dev); await page.goto("/app"); await streamSettled(page); await shot(page, `language-home-${l}`);
    await page.goto("/app/help"); await streamSettled(page); await shot(page, `language-help-${l}`);
  }
  await page.request.patch("/api/me", { data: { locale: "en", largeText: true }, headers: { origin: new URL(page.url()).origin } });
  await fresh(dev); await page.goto("/app"); await streamSettled(page); await shot(page, "language-home-en-larger-text");
  await fresh2(context);
});
