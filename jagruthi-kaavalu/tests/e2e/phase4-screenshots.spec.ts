import fs from "node:fs";
import postgres from "postgres";
import { expect, test, type Page } from "@playwright/test";
import { createAnalyticsHousehold } from "./analytics-fixtures";
import { PASSWORD } from "./helpers";

/* Phase 4 documentation screenshots (SHOTS=1 only; device scale factor 1). Fictional demonstration
 * fixtures only; no secrets are captured (the device page is shot before any secret is issued). */
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture documentation screenshots");
test.describe.configure({ timeout: 600_000 });
test.use({ deviceScaleFactor: 1 });
const OUT = "docs/reports/screenshots/phase-4";
const sql = postgres(process.env.E2E_DATABASE_URL ?? "", { onnotice: () => {}, max: 2 });
test.afterAll(async () => { await sql.end(); });

async function login(page: Page, locale: string, tours = true) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email: "engineer@jk.local", password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["plat_overview", "plat_households", "plat_devices", "plat_analytics", "plat_notifications", "plat_research", "plat_health", "plat_reports"])
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: tours }, headers: { origin } });
  if (!tours) await page.request.delete("/api/me/tutorials", { headers: { origin } });
  await page.request.patch("/api/me", { data: { locale, largeText: false }, headers: { origin } });
}
async function shot(page: Page, name: string, full = true) {
  // the console streams (loading.tsx): wait for the real page, not the skeleton
  await page.waitForLoadState("networkidle");
  await page.locator("h1").first().waitFor();
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
}

test("capture", async ({ page }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const tag = Date.now().toString(36);
  for (const [i, name] of [["a", "Sharma family (demonstration)"], ["b", "Iyer family (demonstration)"], ["c", "Kulkarni family (demonstration)"]] as const) {
    const f = await createAnalyticsHousehold(sql, { tag: `s${i}${tag}`, householdName: name, adminName: "Kavya Sharma", memberName: "Arjun Sharma", demonstration: true, deviceName: "Kitchen sensor (demo)" });
    if (i === "b") await sql`update public.devices set last_seen_at = now() - interval '3 hours' where id = ${f.deviceId}`;
  }
  // hourly summaries for the fixture telemetry (maintenance role), so analytics show real rollup coverage
  await sql.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); await tx`select * from public.rollup_process_batch(5000)`; });
  await sql`insert into public.maintenance_runs (task, status, finished_at, items) values ('rollup', 'ok', now(), 1)`;
  await login(page, "en");
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [p, n] of [["/system", "overview-desktop"], ["/system/households", "households-desktop"], ["/system/devices", "devices-desktop"],
    ["/system/analytics?range=7d", "analytics-desktop"], ["/system/notifications?range=7d", "notifications-desktop"], ["/system/research?range=30d", "research-desktop"],
    ["/system/activity", "activity-desktop"], ["/system/reports", "reports-desktop"], ["/system/health", "health-desktop"]] as const) {
    await page.goto(p); await shot(page, n);
  }
  const [dev] = await sql`select id from public.devices where kind = 'physical' and household_id is not null order by created_at desc limit 1`;
  await page.goto(`/system/devices/${dev!.id}`); await shot(page, "device-detail-desktop");
  const [hh] = await sql`select public.household_ref(id) r from public.households where is_demonstration order by created_at desc limit 1`;
  await page.goto(`/system/households/${hh!.r}`); await shot(page, "household-detail-desktop");
  await page.goto("/system/households?search=H-00000000"); await shot(page, "households-empty-state", false);
  await page.goto("/platform-report?range=7d"); await shot(page, "platform-report-preview");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [p, n] of [["/system", "overview-mobile"], ["/system/devices", "devices-mobile"], ["/system/analytics?range=7d", "analytics-mobile"], ["/system/health", "health-mobile"]] as const) {
    await page.goto(p); await shot(page, n);
  }
  await page.goto("/system"); await page.getByRole("button", { name: "Sections" }).click(); await shot(page, "mobile-section-menu", false);
  for (const locale of ["kn", "hi"]) {
    await login(page, locale);
    await page.goto("/system"); await shot(page, `overview-${locale}-mobile`);
    await page.goto("/system/analytics?range=7d"); await shot(page, `analytics-${locale}-mobile`);
  }
  // A4 platform reports in three languages (browser print engine, same as "Save as PDF")
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, locale);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/platform-report?range=7d");
    await page.locator("[data-report-sheet] h1").waitFor();
    await page.waitForLoadState("networkidle");
    await page.emulateMedia({ media: "print" });
    await page.pdf({ path: `${OUT}/platform-report-a4-${locale}.pdf`, format: "A4", printBackground: true, preferCSSPageSize: true });
    await page.emulateMedia({ media: "screen" });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "en", false);
  await page.goto("/system"); await page.locator(".driver-popover").waitFor(); await shot(page, "tutorial-overview-mobile", false);
});
