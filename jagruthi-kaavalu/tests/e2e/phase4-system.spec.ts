import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createAnalyticsHousehold, type AnalyticsFixture } from "./analytics-fixtures";
import { measureLayout } from "./layout-measure";
import { PASSWORD, streamSettled } from "./helpers";

/* Phase 4 platform console, in the browser against the production build. The server runs as the
 * restricted jk_app_e2e login (playwright.config.ts). Isolated jk_e2e database only; fictional
 * demonstration fixtures; no real hardware, push or email. */

test.describe.configure({ timeout: 420_000 });
const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const tag = Date.now().toString(36);
const ENGINEER = "engineer@jk.local";
const HOUSEHOLD_ADMIN = "admin@jk.local";
const MEMBER = "ravi@jk.local";
const PAGES = ["/system", "/system/households", "/system/devices", "/system/analytics?range=7d", "/system/notifications?range=7d",
  "/system/research?range=30d", "/system/activity", "/system/reports", "/system/health"];
const TOURS = ["plat_overview", "plat_households", "plat_devices", "plat_analytics", "plat_notifications", "plat_research", "plat_health", "plat_reports"];
let demo: AnalyticsFixture;

test.beforeAll(async () => {
  demo = await createAnalyticsHousehold(sql, { tag: `p4${tag}`, householdName: "Kulkarni family, Malleshwaram (demonstration)", adminName: "Neha Kulkarni",
    memberName: "Suresh Patil", demonstration: true, deviceName: "Kitchen sensor (demo)" });
});
test.afterAll(async () => { await sql.end(); });

/** tours: true = every platform tour already seen; false = none seen; a key = only that tour unseen (the
 *  others would otherwise start by themselves and, by design, end on the first tap outside them). */
async function login(page: Page, email: string, locale = "en", tours: boolean | string = true) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  if (tours !== true) await page.request.delete("/api/me/tutorials", { headers: { origin } });
  if (tours !== false) for (const tour of TOURS.filter((t) => t !== tours)) await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  expect((await page.request.patch("/api/me", { data: { locale, largeText: false }, headers: { origin } })).ok()).toBeTruthy();
}
async function expectFits(page: Page, label: string) {
  const m = await measureLayout(page);
  expect(m.scrollWidth, `${label}: document wider than viewport; ${[...m.offenders, ...m.textSpill].join(" | ")}`).toBeLessThanOrEqual(m.viewport + 1);
  expect([...m.chartsOutside, ...m.cardsOutside], label).toEqual([]);
}

test("ordinary members and household administrators cannot reach platform pages or APIs (HTTP boundary)", async ({ page, request }) => {
  const anon = await request.get("/api/system/export/devices?range=7d");
  expect(anon.status()).toBe(401);
  for (const who of [MEMBER, HOUSEHOLD_ADMIN]) {
    await login(page, who);
    for (const p of ["/system", "/system/households", "/system/health", "/platform-report"]) {
      await page.goto(p);
      await expect(page).toHaveURL(/\/app(\/|$|\?)/);
    }
    const origin = new URL(page.url()).origin;
    expect((await page.request.get("/api/system/export/households?range=7d")).status()).toBe(403);
    expect((await page.request.post("/api/system/research/export", { data: { range: "7d", purpose: "attempted bypass of consent rules" }, headers: { origin } })).status()).toBe(403);
    expect((await page.request.post(`/api/system/devices/${demo.deviceId}/rotate`, { data: { confirmPaired: true }, headers: { origin } })).status()).toBe(403);
    expect((await page.request.post("/api/system/retention", { data: {}, headers: { origin } })).status()).toBe(403);
  }
  const [r] = await sql`select count(*)::int n from public.audit_logs where action = 'platform.access_denied' and created_at > now() - interval '10 minutes'`;
  expect(r!.n).toBeGreaterThanOrEqual(8);
});

test("platform pages fit phone and desktop in three languages, have no axe violations, and never show household names or emails", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, ENGINEER, locale);
    for (const [w, h] of [[390, 844], [1280, 900]] as const) {
      if (locale !== "en" && w === 1280) continue;
      await page.setViewportSize({ width: w, height: h });
      for (const p of PAGES) {
        await page.goto(p);
        await expect(page.locator("h1").first()).toBeVisible();
        await expect(page.locator("[role='alert']:has-text('wrong')")).toHaveCount(0);
        await expectFits(page, `${locale} ${w} ${p}`);
        // visible text (the bundled translations legitimately contain the example "Rao family")
        const text = await page.locator("body").innerText();
        expect(text, p).not.toContain("Kulkarni family");
        expect(text, p).not.toContain("Rao family, Jayanagar");
        expect(text, p).not.toMatch(/@fixture\.test|admin@jk\.local|ravi@jk\.local/);
        expect(text, p).not.toContain("This information could not be loaded");
        if (w === 390) {
          const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
          expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${locale} ${p}`).toEqual([]);
        }
      }
    }
  }
});

test("mobile section menu, household drill-down, device actions, guided tour", async ({ page }) => {
  await login(page, ENGINEER, "en", "plat_overview");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/system/households?status=demonstration");
  await page.getByRole("button", { name: "Sections" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("link", { name: "System health" })).toBeVisible();
  await dlg.getByRole("link", { name: "Devices" }).click();
  await expect(page).toHaveURL(/\/system\/devices/);
  // drill-down from the household list to its detail (anonymous reference only)
  await page.goto("/system/households?status=demonstration");
  // wait until the streamed list has finished loading: a click made while React is still hydrating a
  // streamed section can be dropped (observed in Phase 4.5; the user simply taps again)
  await page.waitForLoadState("networkidle");
  await streamSettled(page);   // Phase 5: React 19.3 batches Suspense reveals; networkidle can come first
  const ref = (await sql`select public.household_ref(${demo.hid}) as ref`)[0]!.ref as string;
  await page.getByRole("link", { name: new RegExp(ref) }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(ref);
  await expect(page.getByText("Platform administrators cannot archive").first()).toBeVisible();
  // an unpaired lab unit of this test's own (the seeded JK-ESP32DEMO is paired by flows.spec.ts when the
  // whole suite runs): re-issue a pairing code and rotate the secret (shown once)
  const [dev] = await sql`insert into public.devices (serial, kind, name) values (${`JK-P4${tag.toUpperCase()}`.slice(0, 19)}, 'physical', 'Lab unit (test)') returning id`;
  await page.goto(`/system/devices/${dev!.id}`);
  await page.getByRole("button", { name: "Issue a new pairing code" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText(/Pairing code \(valid 24 hours/)).toBeVisible();
  await page.getByRole("button", { name: "Rotate device secret" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("DEVICE_SECRET =")).toBeVisible();
  // a paired device's secret cannot be rotated without the explicit confirmation
  const origin = new URL(page.url()).origin;
  const noConfirm = await page.request.post(`/api/system/devices/${demo.deviceId}/rotate`, { data: {}, headers: { origin } });
  expect(noConfirm.status()).toBe(409);
  expect((await page.request.post(`/api/system/devices/${demo.deviceId}/decommission`, { data: {}, headers: { origin } })).status()).toBe(409);
  // the overview tour starts on first visit and can be closed without blocking the page
  await page.goto("/system");
  const pop = page.locator(".driver-popover");
  await expect(pop).toBeVisible({ timeout: 10_000 });
  await expect(pop).toContainText("Platform at a glance");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
});

test("CSV exports are private, formula-safe, bounded and audited; the A4 platform report prints full width", async ({ page }) => {
  await login(page, ENGINEER);
  for (const ds of ["devices", "households", "firmware", "incidents", "notifications", "coverage"]) {
    const r = await page.request.get(`/api/system/export/${ds}?range=7d`);
    expect(r.status(), ds).toBe(200);
    expect(r.headers()["content-type"]).toContain("text/csv");
    expect(r.headers()["cache-control"]).toContain("no-store");
    const text = await r.text();
    expect(text).not.toMatch(/@jk\.local|@fixture\.test|Kulkarni|Rao family|secret_hash|code_hash/i);
  }
  expect((await page.request.get("/api/system/export/passwords?range=7d")).status()).toBe(404);
  expect((await page.request.get("/api/system/export/devices?range=365d")).status()).toBe(422);
  const [a] = await sql`select count(*)::int n from public.audit_logs where action = 'platform.export' and created_at > now() - interval '10 minutes'`;
  expect(a!.n).toBeGreaterThanOrEqual(6);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/platform-report?range=7d");
  await expect(page.locator("[data-report-sheet] h1")).toBeVisible();
  // Phase 5.1: the report states the tenancy mode this server actually runs (this suite: shared)
  await expect(page.locator("[data-report-sheet]")).toContainText("Tenancy mode on this server: shared.");
  await expect(page.locator("[data-report-sheet]")).not.toContainText("not implemented");
  await page.emulateMedia({ media: "print" });
  const m = await page.evaluate(() => {
    const sheet = document.querySelector("[data-report-sheet]")!.getBoundingClientRect();
    const visibleControls = [...document.querySelectorAll(".print-toolbar, button")].filter((e) => (e as HTMLElement).offsetParent !== null).length;
    return { width: sheet.width, controls: visibleControls };
  });
  expect(m.width).toBeGreaterThan(650);
  expect(m.controls).toBe(0);
  await page.emulateMedia({ media: "screen" });
});

test("responsive sweep: 320-1440 px and landscape, plus larger text, on the busiest platform pages", async ({ page }) => {
  await login(page, ENGINEER);
  const sizes: [number, number][] = [[320, 568], [360, 740], [375, 667], [390, 844], [393, 852], [414, 896], [430, 932], [768, 1024], [1024, 768], [1440, 900], [844, 390]];
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of ["/system", "/system/analytics?range=30d", "/system/devices", "/system/health"]) {
      await page.goto(p);
      await expectFits(page, `${w}x${h} ${p}`);
    }
  }
  // larger-text mode (the household accessibility preference also applies to the console)
  const origin = new URL(page.url()).origin;
  expect((await page.request.patch("/api/me", { data: { locale: "en", largeText: true }, headers: { origin } })).ok()).toBeTruthy();
  for (const [w, h] of [[320, 568], [390, 844], [1280, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of ["/system", "/system/households", "/system/analytics?range=7d"]) { await page.goto(p); await expectFits(page, `large ${w} ${p}`); }
  }
  await page.request.patch("/api/me", { data: { locale: "en", largeText: false }, headers: { origin } });
});

test("the scheduled offline-check route refuses callers without the CRON_SECRET bearer (fails closed when it is unset)", async ({ request }) => {
  const set = !!process.env.CRON_SECRET;
  for (const headers of [{}, { authorization: "Bearer wrong-secret" }, { authorization: "Bearer " }] as Record<string, string>[]) {
    const r = await request.get("/api/cron/offline-check", { headers });
    expect(r.status(), JSON.stringify(headers)).toBe(403);
    expect(await r.text()).not.toMatch(/opened|pushRetries/);
  }
  // without a configured secret, no bearer value at all is accepted
  if (!set) expect((await request.get("/api/cron/offline-check", { headers: { authorization: "Bearer undefined" } })).status()).toBe(403);
});

test("engineering pages with a lab virtual device fit a phone in Kannada and Hindi: the device picker never widens the page (Phase 5.1)", async ({ page }) => {
  // the defect: a native <select> is as wide as its longest option, and "JK-LAB… (lab virtual device)" in
  // Kannada is wider than a phone, so the page overflowed and the mobile browser zoomed out (which also
  // pushed a tour's Next button off the visible screen)
  await sql`insert into public.devices (serial, kind, name) values (${`JK-LABP51${tag.toUpperCase()}`.slice(0, 19)}, 'virtual', 'Lab unit (test)')`;
  for (const locale of ["kn", "hi"]) {
    await login(page, ENGINEER, locale);
    for (const w of [320, 390]) {
      await page.setViewportSize({ width: w, height: 800 });
      for (const p of ["/system/telemetry", "/system/analysis"]) {
        await page.goto(p);
        await streamSettled(page);
        await expect(page.locator("select").filter({ has: page.locator("option", { hasText: "JK-LABP51" }) })).toHaveCount(1);
        await expectFits(page, `${locale} ${w} ${p}`);
      }
    }
  }
});
