import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { hashPassword } from "../../src/lib/server/crypto";
import { PASSWORD, noHorizontalOverflow, streamSettled } from "./helpers";

/* Phase 5 browser verification against the production build (isolated jk_e2e database, synthetic
 * fixture households created here: no real people, no real device, no real push service).
 * - tel: links are never followed: an init script records the click and cancels navigation;
 * - no notification permission is granted and no push message is sent;
 * - screenshots (SHOTS=1 only; docs/reports/screenshots/phase-5) show only these synthetic fixtures. */

test.describe.configure({ mode: "serial", timeout: 180_000 });
const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const OUT = "docs/reports/screenshots/phase-5";
const tag = Date.now().toString(36);
const mail = (n: string) => `${n}.${tag}@p5.test`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const fx = {} as { hid: string; admin: string; member: string; dev: string; vdev: string; adminEmail: string; memberEmail: string };

async function makeUser(email: string, name: string) {
  const [u] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${email}, now(), ${sql.json({ full_name: name })}) returning id`;
  await sql`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PASSWORD)})`;
  await sql`update public.profiles set display_name = ${name} where id = ${u!.id}`;
  return u!.id as string;
}
async function freshDevice() {
  await sql`update public.devices set last_seen_at = now() where id = ${fx.dev}`;
}
async function leak(isSimulation = false) {
  const dev = isSimulation ? fx.vdev : fx.dev;
  const [a] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${fx.hid}, ${dev}, 'POSSIBLE_LEAK', 'critical', ${isSimulation}) returning id`;
  return a!.id as string;
}
const resolveAll = () => sql`update public.alert_events set status = 'resolved', resolved_at = now() where household_id = ${fx.hid} and status = 'active'`;

async function signIn(page: Page, email: string, locale = "en") {
  await page.addInitScript(() => {
    // Never follow tel: links in tests: record and cancel.
    (window as unknown as { __tel: string[] }).__tel = [];
    document.addEventListener("click", (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href^='tel:']");
      if (a) { e.preventDefault(); (window as unknown as { __tel: string[] }).__tel.push(a.getAttribute("href")!); }
    }, true);
  });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "alerts", "history", "help", "profile", "practice", "manage"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
  await page.request.patch("/api/me", { data: { locale, largeText: false, reducedMotion: false }, headers: { origin } });
}
const shot = async (page: Page, name: string) => { if (!process.env.SHOTS) return; fs.mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true }); };

test.beforeAll(async () => {
  fx.adminEmail = mail("asha"); fx.memberEmail = mail("ravi");
  fx.admin = await makeUser(fx.adminEmail, "Asha (synthetic)");
  fx.member = await makeUser(fx.memberEmail, "Ravi (synthetic)");
  const [h] = await sql`insert into public.households (name, created_by) values ('Synthetic Home P5', ${fx.admin}) returning id`;
  fx.hid = h!.id;
  await sql`insert into public.household_members (household_id, user_id, role) values (${fx.hid}, ${fx.admin}, 'admin'), (${fx.hid}, ${fx.member}, 'member')`;
  const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at, name)
    values (${"JK-P5" + randomBytes(3).toString("hex").toUpperCase()}, 'physical', ${fx.hid}, 'active', now(), now(), 'Kitchen sensor') returning id`;
  fx.dev = d!.id;
  await sql`insert into public.device_credentials (device_id, secret_hash) values (${fx.dev}, ${sha(randomBytes(16).toString("hex"))})`;
  await sql`insert into public.device_status (device_id, household_id, valve_reported, valve_mode, mq6_valid, mq2_valid, warming_up)
    values (${fx.dev}, ${fx.hid}, 'open', 'simulated', true, true, false)`;
  const [v] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, name)
    values (${"JK-V5" + randomBytes(3).toString("hex").toUpperCase()}, 'virtual', ${fx.hid}, 'active', now(), 'Practice device') returning id`;
  fx.vdev = v!.id;
  await sql`insert into public.device_status (device_id, household_id) values (${fx.vdev}, ${fx.hid})`;
});
test.afterAll(async () => { await resolveAll().catch(() => {}); await sql.end(); });

test("home: headline status, separate freshness facts, emergency actions, readiness; no overflow; axe", async ({ page }) => {
  await freshDevice();
  await signIn(page, fx.adminEmail);
  await page.goto("/app"); await streamSettled(page);
  const hero = page.locator("[data-hero-state]");
  await expect(hero).toBeVisible();
  await expect(page.getByText("If you smell gas, leave first.", { exact: false }).first()).toBeVisible();
  for (const label of ["Last device contact", "Last valid gas reading", "This phone last refreshed", "Gas supply (last report)"]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByText("Household readiness")).toBeVisible();
  await expect(page.getByText(/2 members/)).toBeVisible();
  // the call link is a tel: link, intercepted
  await page.locator("a[href='tel:1906']").first().click();
  expect(await page.evaluate(() => (window as unknown as { __tel: string[] }).__tel)).toEqual(["tel:1906"]);
  await noHorizontalOverflow(page);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await shot(page, "01-home-synthetic");
});

test("a connected device whose valid gas readings are old is not 'Monitoring active'; a fresh valid reading is (Phase 5.1)", async ({ page }) => {
  await resolveAll();
  await freshDevice();                                     // contact now (as a command poll would do)
  const seq = Date.now() % 1_000_000_000;
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, dht22_valid)
    values (${fx.hid}, ${fx.dev}, ${"p51-" + tag}, ${seq}, now() - interval '10 minutes', 400, 300, true, true, false)`;
  await signIn(page, fx.memberEmail);
  await page.goto("/app"); await streamSettled(page);
  const hero = page.locator("[data-hero-state]");
  await expect(hero).toContainText("Monitoring unavailable");
  await expect(hero).not.toContainText("Monitoring active");
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, dht22_valid)
    values (${fx.hid}, ${fx.dev}, ${"p51-" + tag}, ${seq + 1}, now(), 410, 305, true, true, false)`;
  await freshDevice();
  await page.reload(); await streamSettled(page);
  await expect(hero).toContainText("Monitoring active");
});

test("call buttons work in English, Kannada and Hindi and say to call only from outside (Phase 5.1)", async ({ page }) => {
  const NOTE = { en: "Call only after you are outside.", kn: "ಹೊರಗೆ ಹೋದ ನಂತರವೇ ಕರೆ ಮಾಡಿ.", hi: "बाहर निकलने के बाद ही कॉल करें।" } as const;
  await resolveAll();
  await freshDevice();
  for (const locale of ["en", "kn", "hi"] as const) {
    // Home: emergency actions
    await signIn(page, fx.memberEmail, locale);
    await page.goto("/app"); await streamSettled(page);
    await expect(page.locator("[data-call-note]").first()).toHaveText(NOTE[locale]);
    await page.locator("#main a[href='tel:1906']").first().click();
    // emergency screen of a genuine incident
    const alertId = await leak(false);
    await page.goto("/app"); await streamSettled(page);
    const dlg = page.locator("[data-emergency-open='true']");
    await expect(dlg).toBeVisible({ timeout: 15_000 });
    await expect(dlg).toContainText(NOTE[locale]);
    const call = dlg.locator("a[href='tel:1906']").first();
    const box = (await call.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);          // a comfortable touch target in every language
    await call.click();
    // (each signIn adds the interceptor once more, so a click can be recorded more than once)
    const tel = await page.evaluate(() => (window as unknown as { __tel: string[] }).__tel);
    expect(tel.length).toBeGreaterThan(0);
    expect(new Set(tel)).toEqual(new Set(["tel:1906"]));
    await sql`update public.alert_events set status = 'resolved', resolved_at = now() where id = ${alertId}`;
  }
});

test("genuine emergency: leave-first, no looping animation, honest 'seen', family responses recorded; tours do not start", async ({ page }) => {
  await freshDevice();
  const alertId = await leak(false);
  await signIn(page, fx.memberEmail);
  await sql`delete from public.tutorial_progress where user_id = ${fx.member} and tour_key = 'home'`; // a tour WOULD start without the emergency
  await page.goto("/app"); await streamSettled(page);
  const dlg = page.locator("[data-emergency-open='true']");
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  await expect(dlg.locator("#em-first")).toContainText("leave the area first");
  await expect(dlg).toContainText("\"Seen\" only records that you saw this alert");
  // no infinite animation anywhere in the emergency view
  const looping = await page.evaluate(() => [...document.querySelectorAll("[data-emergency-open] *")].filter((el) => getComputedStyle(el).animationIterationCount === "infinite" && !el.classList.contains("animate-spin")).length);
  expect(looping).toBe(0);
  expect(await page.evaluate(() => document.documentElement.dataset.emergency)).toBe("active");
  await expect(page.locator(".driver-popover")).toHaveCount(0);
  await dlg.locator("[data-response='outside']").click();
  await expect(dlg.getByText("Your status: Outside / away (self-reported)")).toBeVisible();
  const rows = await sql`select status from public.incident_responses where alert_id = ${alertId} and user_id = ${fx.member}`;
  expect(rows.map((r) => r.status)).toEqual(["outside"]);
  const [ack] = await sql`select count(*)::int n from public.alert_acknowledgements where alert_id = ${alertId} and user_id = ${fx.member}`;
  expect(ack!.n).toBe(1);
  expect((await sql`select status from public.alert_events where id = ${alertId}`)[0]!.status).toBe("active"); // seen never resolves
  await shot(page, "02-emergency-genuine-synthetic");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("emergency-banner")).toBeVisible();
  await expect(dlg).toHaveCount(0);
  // the minimised banner has its own row: the header (language, manage) is below it, not covered
  const banner = (await page.getByTestId("emergency-banner").boundingBox())!;
  const header = (await page.locator(".app-header").boundingBox())!;
  expect(header.y).toBeGreaterThanOrEqual(banner.y + banner.height - 1);
  await page.locator(".app-header select, .app-header [role='combobox']").first().click({ trial: true });   // reachable, not obscured
  await sql`insert into public.tutorial_progress (user_id, tour_key, completed_at) values (${fx.member}, 'home', now()) on conflict (user_id, tour_key) do update set completed_at = now()`;
  await resolveAll();
});

test("a genuine incident takes precedence over a practice incident", async ({ page }) => {
  await freshDevice();
  await leak(true);
  const genuine = await leak(false);
  await signIn(page, fx.adminEmail);
  await page.goto("/app"); await streamSettled(page);
  const dlg = page.locator("[data-emergency-open='true']");
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  await expect(dlg).toHaveAttribute("data-practice", "false");
  await expect(dlg.locator(`a[href='/app/alerts/${genuine}']`)).toBeVisible();
  await resolveAll();
});

test("network lost and restored: honest offline state, no monitoring claim, then a fresh status on the same session (Phase 5.1, scenario H)", async ({ page, context }) => {
  await freshDevice();
  await signIn(page, fx.memberEmail);
  await page.goto("/app"); await streamSettled(page);
  const hero = page.locator("[data-hero-state]");
  await expect(hero).not.toHaveAttribute("data-hero-state", "browser_offline");
  await context.setOffline(true);
  await expect(hero).toHaveAttribute("data-hero-state", "browser_offline", { timeout: 10_000 });
  await expect(page.getByText("You are offline. Showing the last information this phone received.")).toBeVisible();
  await expect(hero).not.toContainText("Monitoring active");                  // no claim while nothing can be checked
  await freshDevice();
  await context.setOffline(false);
  // the poller resumes by itself: a successful status request, and the offline state is gone
  const res = await page.waitForResponse((r) => r.url().includes("/api/household/status") && r.request().method() === "GET", { timeout: 20_000 });
  expect(res.status()).toBe(200);
  await expect(hero).not.toHaveAttribute("data-hero-state", "browser_offline", { timeout: 15_000 });
  await expect(page.getByText("You are offline. Showing the last information this phone received.")).toHaveCount(0);
  // the session survived the outage: no sign-in page, and the API still knows who this is
  expect(new URL(page.url()).pathname).toBe("/app");
  // (GET /api/me answers 200 with null when signed out, so check whose session it is)
  const me = (await (await page.request.get("/api/me")).json()) as { data: { email: string } | null };
  expect(me.data?.email).toBe(fx.memberEmail);
});

test("a shut-off the device reports as failed is shown as failed, with no claim that the gas is off (Phase 5.1, scenario E-7)", async ({ page }) => {
  await freshDevice();
  const alertId = await leak(false);
  const [c] = await sql`insert into public.device_commands (household_id, device_id, alert_id, is_simulation, idempotency_key, expires_at, status, nonce, requested_by)
    values (${fx.hid}, ${fx.dev}, ${alertId}, false, ${"e7-" + tag}, now() + interval '10 minutes', 'REQUESTED', ${sha(tag + "e7")}, ${fx.admin}) returning id`;
  for (const st of ["AUTHORIZED", "QUEUED", "DELIVERED", "FAILED"]) {
    await sql`update public.device_commands set status = ${st}, delivered_at = case when ${st} = 'DELIVERED' then now() else delivered_at end,
      finished_at = case when ${st} = 'FAILED' then now() else finished_at end, failure_reason = case when ${st} = 'FAILED' then 'valve_driver_error' else failure_reason end
      where id = ${c!.id}`;
  }
  await signIn(page, fx.memberEmail);
  await page.goto("/app"); await streamSettled(page);
  const dlg = page.locator("[data-emergency-open='true']");
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  await expect(dlg.getByTestId("command-stage")).toHaveAttribute("data-stage", "failed");
  await expect(dlg).toContainText("The device reported that the shut-off failed");
  await expect(dlg).toContainText("Do not assume the gas is off.");
  await expect(dlg).not.toContainText(/verified|valve (is )?closed|gas has been (shut )?off|gas is now off/i);
  await expect(dlg.locator("a[href='tel:1906']").first()).toBeVisible();
  await resolveAll();
});

test("a push notification that failed is shown on the incident as not delivered, never as accepted (Phase 5.1, scenario E-6)", async ({ page }) => {
  await freshDevice();
  const alertId = await leak(false);
  // the push sender's outcome for this member is recorded as failed (as the retry worker leaves it after its last attempt)
  await sql`insert into public.notification_logs (household_id, user_id, alert_id, channel, status, detail, attempts, last_attempt_at)
    values (${fx.hid}, ${fx.member}, ${alertId}, 'push', 'failed', 'gone', 3, now())`;
  await resolveAll();
  await signIn(page, fx.memberEmail);
  await page.goto(`/app/alerts/${alertId}`); await streamSettled(page);
  await expect(page.locator("#main")).toContainText("Push notification not delivered (1)");
  await expect(page.locator("#main")).not.toContainText("Push notification accepted by the push service");
});

test("shut-off while offline: honestly not sent, nothing queued", async ({ page, context }) => {
  await freshDevice();
  await leak(false);
  await signIn(page, fx.adminEmail);
  await page.goto("/app"); await streamSettled(page);
  const dlg = page.locator("[data-emergency-open='true']");
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  const before = (await sql`select count(*)::int n from public.device_commands where device_id = ${fx.dev}`)[0]!.n;
  await context.setOffline(true);
  await dlg.getByTestId("shutoff-button").click();
  await expect(dlg.getByTestId("command-stage")).toHaveAttribute("data-stage", "not_sent_offline");
  await expect(dlg).toContainText("Nothing was saved to send later");
  await shot(page, "03-shutoff-offline-not-sent-synthetic");
  await context.setOffline(false);
  await page.waitForTimeout(1500);
  expect((await sql`select count(*)::int n from public.device_commands where device_id = ${fx.dev}`)[0]!.n).toBe(before);
  await resolveAll();
});

test("alerts centre filters and incident detail with recorded timeline", async ({ page }) => {
  await freshDevice();
  const a = await leak(false);
  await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
    values (${fx.hid}, ${fx.dev}, 'DEVICE_OFFLINE', 'warning', false, 'resolved', now() - interval '2 hours', now() - interval '1 hour')`;
  await signIn(page, fx.adminEmail);
  await page.goto("/app/alerts"); await streamSettled(page);
  await expect(page.locator("[data-emergency-open='true']")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByText("Not yet seen by you").first()).toBeVisible();
  await page.getByRole("button", { name: "Device", exact: true }).click();
  await expect(page.locator(`[data-alert-id='${a}']`)).toHaveCount(0);
  await page.getByRole("button", { name: "Urgent", exact: true }).click();
  await expect(page.locator(`[data-alert-id='${a}']`)).toBeVisible();
  await shot(page, "04-alerts-centre-synthetic");
  await page.goto(`/app/alerts/${a}`); await streamSettled(page);
  await expect(page.getByTestId("incident-timeline").locator("[data-ev='started']")).toBeVisible();
  await expect(page.getByText("Only events stored by the system are shown.", { exact: false })).toBeVisible();
  await expect(page.getByTestId("family-list")).toContainText("Ravi (synthetic)");
  await shot(page, "05-incident-detail-synthetic");
  // another household's id is a 404
  const r = await page.goto(`/app/alerts/${randomUUIDLike()}`);
  expect(r!.status()).toBe(404);
  await resolveAll();
});
const randomUUIDLike = () => "00000000-0000-4000-8000-000000000000";

test("history: recorded summary without a score, filters, links", async ({ page }) => {
  await signIn(page, fx.adminEmail);
  await page.goto("/app/history?range=month"); await streamSettled(page);
  const sum = page.getByTestId("activity-summary");
  await expect(sum).toContainText("Zero recorded incidents does not mean there was no leak");
  await expect(sum).not.toContainText("%");
  await page.locator("a[href*='src=practice']").click();
  await expect(page).toHaveURL(/src=practice/);
  await shot(page, "06-history-synthetic");
});

test("help: leave first, sources, limits, checklist persists; offline guide in three languages", async ({ page, context }) => {
  await signIn(page, fx.adminEmail);
  await page.goto("/app/help"); await streamSettled(page);
  await expect(page.getByTestId("leave-first")).toBeVisible();
  await page.getByTestId("sources").locator("summary").click();
  await expect(page.getByTestId("sources")).toContainText("1 January 2016");
  await expect(page.locator("#limits-h")).toBeVisible();
  await page.locator("[data-check='contacts'] [role='checkbox']").click();
  await expect(page.getByTestId("checklist-progress")).toContainText("1 of 8");
  await page.reload();
  await expect(page.locator("[data-check='contacts'] [role='checkbox']")).toHaveAttribute("aria-checked", "true");
  await shot(page, "07-help-synthetic");
  for (const [l, text] of [["kn", "ಆಫ್‌ಲೈನ್ ಸುರಕ್ಷತಾ ಮಾರ್ಗದರ್ಶಿ"], ["hi", "ऑफ़लाइन सुरक्षा गाइड"], ["en", "Offline safety guide"]] as const) {
    await context.addCookies([{ name: "jk_locale", value: l, url: new URL(page.url()).origin }]);
    await page.goto("/offline"); await streamSettled(page);
    await expect(page.getByTestId("offline-guide")).toHaveAttribute("data-lang", l);
    await expect(page.getByTestId("offline-guide")).toContainText(text);
    if (l !== "en") await shot(page, `08-offline-guide-${l}`);
  }
});

test("practice: banner, guided scenario with feedback, inert call, completion saved; interrupted by a genuine incident", async ({ page }) => {
  await freshDevice();
  await signIn(page, fx.adminEmail);
  await page.goto("/app/practice"); await streamSettled(page);
  await expect(page.getByTestId("practice-banner")).toBeVisible();
  await page.locator("[data-scenario='urgent']").first().click();
  await expect(page.getByTestId("simulated-screen")).toBeVisible();
  await expect(page.getByTestId("practice-call")).toBeDisabled();
  expect(await page.locator("[data-testid='practice-run'] a[href^='tel:']").count()).toBe(0);
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator("[data-option='a']").click();
  await expect(page.getByTestId("practice-feedback")).toHaveAttribute("data-best", "false");
  await page.locator("[data-option='c']").click();
  await expect(page.getByTestId("practice-feedback")).toHaveAttribute("data-best", "true");
  await shot(page, "09-practice-feedback");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByTestId("practice-done")).toBeVisible();
  const [p] = await sql`select count(*)::int n from public.tutorial_progress where user_id = ${fx.admin} and tour_key = 'practice.urgent' and completed_at is not null`;
  expect(p!.n).toBe(1);
  // no alert, command or notification was produced by practice
  expect((await sql`select count(*)::int n from public.alert_events where household_id = ${fx.hid} and status = 'active'`)[0]!.n).toBe(0);
  await leak(false);
  await expect(page.getByTestId("practice-interrupted")).toBeVisible({ timeout: 15_000 });
  await resolveAll();
});

test("profile: notification facts without asking permission, accessibility, privacy, install guidance", async ({ page }) => {
  await signIn(page, fx.memberEmail);
  await page.goto("/app/profile"); await streamSettled(page);
  const facts = page.getByTestId("push-facts");
  await expect(facts).toBeVisible();
  await expect(facts).toHaveAttribute("data-permission", /default|denied|unsupported/);
  await expect(page.getByText("Notifications are best-effort", { exact: false })).toBeVisible();
  await expect(page.getByTestId("pref-reducedMotion")).toBeAttached();
  await expect(page.getByText("No location is collected", { exact: false })).toBeVisible();
  await expect(page.getByTestId("install-card")).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, "10-profile-synthetic");
});

test("administrator overview shows readiness counts and coordination without individual responses", async ({ page }) => {
  await signIn(page, fx.adminEmail);
  await page.goto("/app/manage"); await streamSettled(page);
  const r = page.getByTestId("admin-readiness");
  await expect(r).toBeVisible();
  await expect(r).toContainText("Counts only");
  await shot(page, "11-admin-readiness-synthetic");
});

test("responsive sweep of Phase 5 pages (320-1440 px) in Kannada and Hindi", async ({ page }) => {
  await signIn(page, fx.adminEmail, "kn");
  for (const [w, h] of [[320, 640], [390, 844], [768, 1024], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const url of ["/app", "/app/alerts", "/app/history", "/app/help", "/app/practice", "/app/profile"]) {
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await noHorizontalOverflow(page);
    }
  }
  await page.request.patch("/api/me", { data: { locale: "hi" }, headers: { origin: new URL(page.url()).origin } });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/app"); await streamSettled(page);
  await noHorizontalOverflow(page);
  await shot(page, "12-home-hindi-360");
});

test("service worker v4: trilingual offline guide and script fonts are precached and served offline", async ({ page, context }) => {
  await signIn(page, fx.memberEmail);
  await page.goto("/app"); await streamSettled(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(async () => page.evaluate(async () => {
    const keys = await caches.keys();
    if (!keys.includes("jk-shell-v4")) return `keys=${keys.join(",")}`;
    const c = await caches.open("jk-shell-v4");
    const urls = (await c.keys()).map((r) => new URL(r.url).pathname);
    const fonts = urls.filter((u) => u.endsWith(".woff2"));
    return [keys.includes("jk-shell-v3") ? "old-cache-kept" : "old-cache-removed", urls.includes("/offline") ? "offline" : "no-offline",
      fonts.some((f) => f.includes("kannada")) ? "kn-font" : "no-kn-font", fonts.some((f) => f.includes("devanagari")) ? "hi-font" : "no-hi-font",
      fonts.some((f) => /cyrillic|greek|vietnamese/.test(f)) ? "extra-subsets" : "no-extra-subsets"].join(" ");
  }), { timeout: 30_000 }).toBe("old-cache-removed offline kn-font hi-font no-extra-subsets");
  await context.addCookies([{ name: "jk_locale", value: "kn", url: new URL(page.url()).origin }]);
  await context.setOffline(true);
  await page.goto("/app/history"); await streamSettled(page);                   // navigation while offline: the service worker serves the guide
  await expect(page.getByTestId("offline-guide")).toHaveAttribute("data-lang", "kn");
  await expect(page.locator("a[href='tel:1906']")).toBeVisible();
  await expect(page.getByTestId("offline-guide")).not.toContainText(/online|reporting|no warning/i);   // no device status offline
  await context.setOffline(false);
});

test("notification category preferences persist; critical warnings cannot be switched off separately", async ({ page }) => {
  await signIn(page, fx.memberEmail);
  await page.goto("/app/profile"); await streamSettled(page);
  const info = page.getByRole("switch", { name: "Room-sensor notices" });
  await expect(info).toBeChecked();
  await info.click({ force: true });
  await expect.poll(async () => (await sql`select notify_info from public.user_preferences where user_id = ${fx.member}`)[0]?.notify_info).toBe(false);
  await page.reload();
  await expect(page.getByRole("switch", { name: "Room-sensor notices" })).not.toBeChecked();
  await expect(page.getByText("Gas warnings and sensor problems are always sent while alerts are on.", { exact: true })).toBeVisible();
  await page.getByRole("switch", { name: "Room-sensor notices" }).click({ force: true });
});

test("system administrator: platform readiness totals only, small counts hidden; no household responses", async ({ page }) => {
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email: "engineer@jk.local", password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  await page.request.post("/api/me/tutorials", { data: { tour: "plat_notifications", step: 0, completed: true }, headers: { origin } });
  await page.goto("/system/notifications"); await streamSettled(page);
  const card = page.getByTestId("platform-readiness");
  await expect(card).toBeVisible();
  for (const v of await card.locator("dd").allInnerTexts()) expect(v === "fewer than 5" || v === "0" || Number(v.replace(/,/g, "")) >= 5, v).toBe(true);
  await expect(card).not.toContainText("Synthetic Home");
  await expect(card).not.toContainText("@");
  // a household member cannot open the platform console (redirected back to the household app)
  await page.context().clearCookies();
  await signIn(page, fx.memberEmail);
  await page.goto("/system/notifications"); await streamSettled(page);
  await expect(page).toHaveURL(/\/app/);
  await expect(page.getByTestId("platform-readiness")).toHaveCount(0);
});

test("streamed rendering never shows a duplicate status, alert or emergency control to the user", async ({ page }) => {
  // React 19.3 keeps a hidden copy (<div hidden id="S:n">) of a streamed section until it reveals it, so
  // strict locators can briefly see two matches. This test samples the page from document start, every
  // animation frame and on every DOM change, and counts only elements actually rendered to the user
  // (checkVisibility() is false inside the hidden segment). It also records whether a hidden copy existed.
  await page.addInitScript(() => {
    const sels: Record<string, string> = {
      hero: "[data-hero-state]", dialog: "[role='alertdialog']", banner: "[data-testid='emergency-banner']",
      shutoffInDialog: "[role='alertdialog'] [data-testid='shutoff-button']", activeNow: "[data-metric='active-now']",
      monitoringNow: "[data-metric='monitoring-now']",
    };
    const w = window as unknown as { __dup: { max: Record<string, number>; hiddenCopies: number; samples: number } };
    w.__dup = { max: Object.fromEntries(Object.keys(sels).map((k) => [k, 0])), hiddenCopies: 0, samples: 0 };
    const sample = () => {
      w.__dup.samples++;
      w.__dup.hiddenCopies = Math.max(w.__dup.hiddenCopies, document.querySelectorAll("div[hidden][id^='S:']").length);
      for (const [k, s] of Object.entries(sels)) {
        const n = [...document.querySelectorAll(s)].filter((el) => (el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).length;
        if (n > w.__dup.max[k]!) w.__dup.max[k] = n;
      }
      // outside the dialog, at most one shut-off button may be rendered (Home's own card)
      const outside = [...document.querySelectorAll("[data-testid='shutoff-button']")].filter((el) => !el.closest("[role='alertdialog']") && (el as HTMLElement).checkVisibility()).length;
      w.__dup.max.shutoffOutside = Math.max(w.__dup.max.shutoffOutside ?? 0, outside);
    };
    new MutationObserver(sample).observe(document, { childList: true, subtree: true, attributes: true });
    const frame = () => { sample(); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  const read = () => page.evaluate(() => (window as unknown as { __dup: { max: Record<string, number>; hiddenCopies: number; samples: number } }).__dup);

  await freshDevice();
  await leak(false);
  await signIn(page, fx.adminEmail);
  await page.goto("/app");
  await expect(page.locator("[data-emergency-open='true']")).toBeVisible({ timeout: 15_000 });
  await streamSettled(page);
  let d = await read();
  expect(d.samples).toBeGreaterThan(10);
  expect(d.max.hero, "status headline").toBeLessThanOrEqual(1);
  expect(d.max.dialog, "emergency dialog").toBe(1);
  expect(d.max.shutoffInDialog, "shut-off inside the dialog").toBe(1);
  expect(d.max.shutoffOutside, "shut-off on Home").toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("emergency-banner")).toBeVisible();
  await page.goto("/app/manage/analytics?range=24h");
  await expect(page.locator("[data-metric='active-now']").filter({ visible: true })).toContainText("Active alerts right now: 1");
  await streamSettled(page);
  d = await read();
  expect(d.max.activeNow, "active alerts notice").toBe(1);
  expect(d.max.banner, "minimised emergency banner").toBeLessThanOrEqual(1);
  await page.goto("/app/manage/device?range=24h");
  await streamSettled(page);
  d = await read();
  expect(d.max.monitoringNow, "monitoring notice").toBe(1);
  test.info().annotations.push({ type: "hidden streamed copies seen (max per sample)", description: String(d.hiddenCopies) });
  await resolveAll();
});

test("unknown addresses and incidents the user may not see get the branded, translated not-found page (Phase 5.1)", async ({ page }) => {
  for (const [locale, title] of [["en", "Page not found"], ["kn", "ಪುಟ ಕಂಡುಬಂದಿಲ್ಲ"], ["hi", "पेज नहीं मिला"]] as const) {
    await signIn(page, fx.memberEmail, locale);
    for (const p of ["/no-such-page", "/app/alerts/00000000-0000-4000-8000-000000000000"]) {
      const r = await page.goto(p);
      expect(r?.status(), p).toBe(404);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(page.locator("main a[href='/']")).toBeVisible();
      await noHorizontalOverflow(page);
    }
  }
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
});
