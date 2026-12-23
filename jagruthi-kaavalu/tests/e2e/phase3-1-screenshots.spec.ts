import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { expect, test, type Page } from "@playwright/test";
import { createAnalyticsHousehold, makeUser, type AnalyticsFixture } from "./analytics-fixtures";
import { PASSWORD } from "./helpers";

/* Phase 3.1 documentation screenshots and A4 PDFs (docs/reports/screenshots/phase-3-1/).
 * Runs only with SHOTS=1, separately from the regression suites (memory: no full-page captures
 * during ordinary runs; device scale factor 1). Fictional people; synthetic telemetry in
 * demonstration households (is_demonstration = true), labelled on every page and in the PDFs. */

test.skip(process.env.SHOTS !== "1", "screenshots only with SHOTS=1");
test.use({ deviceScaleFactor: 1 });
test.describe.configure({ timeout: 420_000 });
const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const tag = Date.now().toString(36);
const dir = path.join("docs", "reports", "screenshots", "phase-3-1");
let demo: AnalyticsFixture;
const other = { emptyAdmin: `empty.${tag}@fixture.test`, practiceAdmin: `practice.${tag}@fixture.test` };

test.beforeAll(async () => {
  fs.mkdirSync(dir, { recursive: true });
  demo = await createAnalyticsHousehold(sql, { tag: `shot${tag}`, householdName: "Sharma family, Basavanagudi (demonstration)", adminName: "Kavya Sharma",
    memberName: "Arjun Sharma", demonstration: true, deviceName: "Kitchen sensor (demo)" });
  const extra = await makeUser(sql, `priya.${tag}@fixture.test`, "Priya Venkataramanan");
  await sql`insert into public.household_members (household_id, user_id, role) values (${demo.hid}, ${extra}, 'member')`;
  // empty household (no device yet)
  const e = await makeUser(sql, other.emptyAdmin, "Neha Kulkarni");
  const [eh] = await sql`insert into public.households (name, created_by, is_demonstration) values ('Kulkarni family (demonstration)', ${e}, true) returning id`;
  await sql`insert into public.household_members (household_id, user_id, role) values (${eh!.id}, ${e}, 'admin')`;
  // practice-only household: a virtual device with one completed practice session
  const pAdmin = await makeUser(sql, other.practiceAdmin, "Suresh Patil");
  const [ph] = await sql`insert into public.households (name, created_by, is_demonstration) values ('Patil family (demonstration)', ${pAdmin}, true) returning id`;
  await sql`insert into public.household_members (household_id, user_id, role) values (${ph!.id}, ${pAdmin}, 'admin')`;
  const [v] = await sql`insert into public.devices (serial, name, kind, household_id, state, paired_at, last_seen_at)
    values (${"JK-V" + randomBytes(3).toString("hex").toUpperCase()}, 'Practice device', 'virtual', ${ph!.id}, 'active', now() - interval '2 days', now() - interval '1 hour') returning id`;
  await sql`insert into public.device_status (device_id, household_id, sample_interval_ms) values (${v!.id}, ${ph!.id}, 2500)`;
  const [ss] = await sql`insert into public.simulation_sessions (household_id, device_id, mode, scenario, created_by, status)
    values (${ph!.id}, ${v!.id}, 'practice', 'normal_ambient', ${pAdmin}, 'completed') returning id`;
  await sql`insert into public.simulation_readings (session_id, device_id, step, sampled_at, mq6_adc, mq2_adc, data_source)
    select ${ss!.id}, ${v!.id}, g, now() - interval '3 hours' + g * interval '2.5 seconds', 250 + (g % 30) + case when g between 600 and 700 then 400 else 0 end, 780 + (g % 20), 'SIMULATED'
    from generate_series(1, 1200) g`;
});
test.afterAll(async () => { await sql.end(); });

async function login(page: Page, email: string, opts: { locale?: string; largeText?: boolean; tours?: boolean } = {}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  if (opts.tours !== false) for (const tour of ["home", "manage", "family", "device", "analytics", "activity", "reports"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
  await page.request.patch("/api/me", { data: { locale: opts.locale ?? "en", largeText: opts.largeText ?? false }, headers: { origin } });
}
async function shot(page: Page, name: string, full = true) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: full });
}
const SECTIONS: [string, string][] = [["overview", "/app/manage"], ["family", "/app/manage/family"], ["device", "/app/manage/device?range=7d"],
  ["analytics", "/app/manage/analytics?range=7d"], ["activity", "/app/manage/activity"], ["reports", "/app/manage/reports?range=7d"]];

test("six sections: English desktop and mobile; Kannada and Hindi mobile and desktop", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, demo.adminEmail, { locale });
    for (const [w, h, label] of [[390, 844, "mobile"], [1280, 900, "desktop"]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, url] of SECTIONS) { await page.goto(url); await expect(page.locator("#main h1").first()).toBeVisible(); await shot(page, `${name}-${locale}-${label}`); }
    }
  }
});

test("states: chart table view, empty, practice data, larger text, tutorial, print preview", async ({ page }) => {
  await login(page, demo.adminEmail);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/analytics?range=24h");
  await page.getByRole("button", { name: "Show as table" }).first().click();
  await page.locator("figure").first().scrollIntoViewIfNeeded();
  await shot(page, "state-chart-table-en-mobile", false);
  await page.goto("/print/household-report?range=7d");
  await shot(page, "print-preview-en-mobile");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/print/household-report?range=7d");
  await shot(page, "print-preview-en-desktop");
  await login(page, demo.adminEmail, { largeText: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/reports?range=7d");
  await shot(page, "state-large-text-reports-en-mobile");
  await page.request.patch("/api/me", { data: { largeText: false }, headers: { origin: new URL(page.url()).origin } });
  await login(page, other.emptyAdmin);
  await page.goto("/app/manage/analytics?range=7d");
  await shot(page, "state-empty-analytics-en-mobile");
  await login(page, other.practiceAdmin);
  await page.goto("/app/manage/analytics?range=24h");
  await shot(page, "state-practice-analytics-en-mobile");
  // a tutorial in progress (reports tour, second step)
  await login(page, demo.adminEmail, { tours: false });
  expect((await page.request.delete("/api/me/tutorials", { headers: { origin: new URL(page.url()).origin } })).ok()).toBeTruthy();   // replay tours
  await page.goto("/app/manage/reports?range=7d");
  await expect(page.locator(".driver-popover")).toBeVisible({ timeout: 10_000 });
  await page.locator(".driver-popover-next-btn").click();
  await shot(page, "state-tutorial-reports-en-mobile", false);
});

test("A4 PDFs in English, Kannada and Hindi", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, demo.adminEmail, { locale });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/print/household-report?range=7d");
    await expect(page.locator("[data-report-sheet]")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: path.join(dir, `report-print-a4-${locale}.pdf`), format: "A4", preferCSSPageSize: true, printBackground: true });
  }
});
