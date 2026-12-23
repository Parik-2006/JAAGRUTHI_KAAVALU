import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { expect, test, type Page } from "@playwright/test";
import { PASSWORD } from "./helpers";
import { createAnalyticsHousehold } from "./analytics-fixtures";

/* Phase 4.5 task P4.5-23: browser verification of all eight platform (system administrator) tutorials,
 * against the production build as the seeded system administrator. Every tour is driven step by step:
 * start on first visit, Next, Back, keyboard, correct target highlighting (or the centred card when a
 * target is absent), the last step, no forced restart afterwards, replay, Escape/close, focus return,
 * reduced motion, phone and desktop positioning, and the three languages. Native-speaker review of the
 * Kannada and Hindi texts remains a manual requirement (not claimed here). */

test.describe.configure({ timeout: 300_000 });
const ENGINEER = "engineer@jk.local";
/* Phase 5.1 (SW-25): the same lifecycle checks now also cover the 12 household tours (as the administrator
 * of a fresh synthetic household with a device, history and a member, no active incident) and the
 * 6 engineering-tool tours (as the system administrator). */
const sql = postgres(process.env.E2E_DATABASE_URL ?? "", { onnotice: () => {}, max: 2 });
let householdAdmin = "";
test.beforeAll(async () => {
  const f = await createAnalyticsHousehold(sql, { tag: `tour${Date.now().toString(36)}`, householdName: "Tour Home (synthetic)", adminName: "Tour Admin (synthetic)",
    memberName: "Tour Member (synthetic)", demonstration: true, deviceName: "Tour sensor" });
  householdAdmin = f.adminEmail;
  // Phase 5.1: a lab virtual device, as the full suite has by this point. Its long Kannada label once made
  // the engineering pages wider than a phone, which pushed the tour's Next button off the visible screen
  // (the spec passed alone and failed in the full run); with it here the tours always run in that state.
  await sql`insert into public.devices (serial, kind, name) values (${`JK-LABT${Date.now().toString(36).toUpperCase()}`.slice(0, 19)}, 'virtual', 'Lab unit (tour test)')`;
});
test.afterAll(async () => { await sql.end(); });
const TOURS: [string, string][] = [
  ["plat_overview", "/system"], ["plat_households", "/system/households"], ["plat_devices", "/system/devices"],
  ["plat_analytics", "/system/analytics?range=7d"], ["plat_notifications", "/system/notifications?range=7d"],
  ["plat_research", "/system/research?range=30d"], ["plat_health", "/system/health"], ["plat_reports", "/system/reports"],
  // Phase 5.1: engineering tools (system administrator)
  ["sys_telemetry", "/system/telemetry"], ["sys_events", "/system/events"], ["sys_analysis", "/system/analysis"],
  ["sys_simulation", "/system/simulation"], ["sys_lab", "/system/lab"], ["sys_aiml", "/system/aiml"],
  // Phase 5.1: household tours (household administrator; member pages included)
  ["home", "/app"], ["alerts", "/app/alerts"], ["history", "/app/history"], ["help", "/app/help"], ["profile", "/app/profile"],
  ["practice", "/app/practice"], ["manage", "/app/manage"], ["family", "/app/manage/family"], ["device", "/app/manage/device"],
  ["analytics", "/app/manage/analytics?range=7d"], ["activity", "/app/manage/activity"], ["reports", "/app/manage/reports"],
];
const who = (key: string) => (key.startsWith("plat_") || key.startsWith("sys_") ? ENGINEER : householdAdmin);
type Step = { t: string; d: string };
const msgs = (l: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/messages", `${l}.json`), "utf8")) as { tour: Record<string, Step[] | string>; common: Record<string, string> };
const EN = msgs("en"), KN = msgs("kn"), HI = msgs("hi");
const steps = (m: typeof EN, k: string) => m.tour[k] as Step[];

async function login(page: Page, locale: string, resetTours: boolean, reduced = false, email = ENGINEER) {
  await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  if (resetTours) expect((await page.request.delete("/api/me/tutorials", { headers: { origin } })).ok()).toBeTruthy();
  expect((await page.request.patch("/api/me", { data: { locale, largeText: false }, headers: { origin } })).ok()).toBeTruthy();
}
const pop = (page: Page) => page.locator(".driver-popover");
const title = (page: Page) => page.locator(".driver-popover-title");

/** The popover is inside the viewport and does not cover the whole screen. */
async function expectPlaced(page: Page) {
  const vp = page.viewportSize()!;
  const b = (await pop(page).boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(-1);
  expect(b.y).toBeGreaterThanOrEqual(-1);
  expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 1);
  expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 1);
  expect(b.width * b.height).toBeLessThan(vp.width * vp.height * 0.8);
}

/** Highlight check: the element marked data-tour=<key>-<i> is the active element, or (if the page has no
 *  such element in this state) the centred card is shown. Returns whether the target was present. */
async function expectTarget(page: Page, key: string, i: number) {
  const target = page.locator(`[data-tour='${key}-${i}']`);
  if (await target.count()) {
    await expect(target.first()).toHaveClass(/driver-active-element/);
    return true;
  }
  await expect(pop(page)).toBeVisible();
  return false;
}

for (const [key, url] of TOURS) {
  test(`tutorial ${key}: start, next, back, keyboard, targets, finish, no forced restart, replay, close, focus`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page, "en", true, false, who(key));
    await page.goto(url);
    const s = steps(EN, key);
    // household and platform tours have at least 3 steps; the engineering-tool tours (Phase 1, one panel
    // each) have 1 or 2, and every check below that needs two steps runs whenever there are two
    expect(s.length).toBeGreaterThanOrEqual(key.startsWith("sys_") ? 1 : 3);
    // starts by itself on the first visit
    await expect(pop(page)).toBeVisible({ timeout: 15_000 });
    await expect(title(page)).toHaveText(s[0]!.t);
    await expectPlaced(page);
    const missing: number[] = [];
    if (!(await expectTarget(page, key, 0))) missing.push(0);
    // Next, Back
    if (s.length > 1) {
      await page.locator(".driver-popover-next-btn").click();
      await expect(title(page)).toHaveText(s[1]!.t);
      await page.locator(".driver-popover-prev-btn").click();
      await expect(title(page)).toHaveText(s[0]!.t);
    }
    // keyboard: alternately Enter on the focused Next button and the Right arrow key; every step highlights
    // its own target. (driver.js 1.14 ignores a zero-duration synthetic key press and a key pressed while a
    // step is still animating, so the arrow key is held for 80 ms like a person's, after the animation.)
    for (let i = 1; i < s.length; i++) {
      if (i % 2) {
        await page.locator(".driver-popover-next-btn").focus();
        await page.keyboard.press("Enter");
      } else {
        // let the previous step's scroll/highlight animation finish (a key pressed mid-animation is ignored)
        await page.waitForTimeout(800);
        await page.keyboard.down("ArrowRight");
        await page.waitForTimeout(80);
        await page.keyboard.up("ArrowRight");
      }
      await expect(title(page)).toHaveText(s[i]!.t);
      await expect(page.locator(".driver-popover-progress-text")).toContainText(String(s.length));
      if (!(await expectTarget(page, key, i))) missing.push(i);
      await expectPlaced(page);
    }
    // the last step's button finishes the tour
    await expect(page.locator(".driver-popover-next-btn")).toHaveText(EN.tour.done as string);
    await page.locator(".driver-popover-next-btn").click();
    await expect(pop(page)).toHaveCount(0);
    // seen: not forced again on the next visit
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForTimeout(1500);
    await expect(pop(page)).toHaveCount(0);
    // replay from the page's button; Escape closes; focus returns to the button
    const replay = page.getByRole("button", { name: EN.common.showTour }).first();
    await replay.focus();
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText(s[0]!.t);
    await page.keyboard.down("Escape");
    await page.waitForTimeout(80);
    await page.keyboard.up("Escape");
    await expect(pop(page)).toHaveCount(0);
    await expect(replay).toBeFocused();
    // the close (×) button also ends it
    await replay.click();
    await expect(pop(page)).toBeVisible();
    await page.locator(".driver-popover-close-btn").click();
    await expect(pop(page)).toHaveCount(0);
    test.info().annotations.push({ type: "targets", description: missing.length ? `steps without a target in this state: ${missing.join(", ")} (centred card shown)` : "every step highlighted its target" });
  });
}

// Phase 5.1: one test per language and audience (platform and engineering tours as the system administrator,
// household tours as the household administrator), so each has its own time budget and its own result;
// every click has its own timeout, so a covered or off-screen button fails with a clear message.
for (const [locale, m] of [["kn", KN], ["hi", HI]] as const) {
  for (const audience of ["platform", "household"] as const) {
    test(`tutorials on a phone in ${locale === "kn" ? "Kannada" : "Hindi"}, ${audience} tours, reduced motion: translated, placed on screen, every step reachable`, async ({ page }) => {
      test.setTimeout(900_000);
      await page.setViewportSize({ width: 390, height: 844 });
      const tours = TOURS.filter(([key]) => (audience === "platform") === (key.startsWith("plat_") || key.startsWith("sys_")));
      await login(page, locale, true, true, who(tours[0]![0]));
      for (const [key, url] of tours) {
        const s = steps(m, key);
        // translation coverage: same number of steps as English, every text present and translated
        expect(s.length, key).toBe(steps(EN, key).length);
        s.forEach((x, i) => { expect(x.t.trim().length).toBeGreaterThan(0); expect(x.d.trim().length).toBeGreaterThan(0); expect(x.d, `${key} ${i}`).not.toBe(steps(EN, key)[i]!.d); });
        await page.goto(url);
        await expect(pop(page), key).toBeVisible({ timeout: 15_000 });
        await expect(title(page)).toHaveText(s[0]!.t);
        // reduced motion: driver.js runs without animation
        expect(await page.evaluate(() => document.body.classList.contains("driver-fade"))).toBe(false);
        for (let i = 1; i < s.length; i++) {
          await test.step(`${key}: next from step ${i - 1} to ${i}`, async () => {
            await page.locator(".driver-popover-next-btn").click({ timeout: 10_000 });
            await expect(title(page), `${key} step ${i}`).toHaveText(s[i]!.t);
            await expectPlaced(page);
          });
        }
        await test.step(`${key}: finish from step ${s.length - 1}`, async () => {
          await page.locator(".driver-popover-next-btn").click({ timeout: 10_000 });
          await expect(pop(page), key).toHaveCount(0);
        });
      }
    });
  }
}

test("on a phone, tapping the dimmed area outside a tour ends it at once (never blocks the page)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "en", true);
  await page.goto("/system");
  await expect(pop(page)).toBeVisible({ timeout: 15_000 });
  let spot: number[] | undefined;
  for (let i = 0; i < steps(EN, "plat_overview").length && !spot; i++) {
    if (i) await page.locator(".driver-popover-next-btn").click();
    await page.waitForTimeout(800);
    const boxes = [await pop(page).boundingBox(), await page.locator(".driver-active-element").first().boundingBox().catch(() => null)].filter(Boolean) as { x: number; y: number; width: number; height: number }[];
    const inside = (x: number, y: number) => boxes.some((b) => x >= b.x - 10 && x <= b.x + b.width + 10 && y >= b.y - 10 && y <= b.y + b.height + 10);
    spot = [[195, 830], [195, 15], [10, 830], [380, 830], [10, 420], [380, 420]].find(([x, y]) => !inside(x!, y!));
  }
  expect(spot, "some step leaves a dimmed point outside the popover and the highlight").toBeTruthy();
  await page.mouse.click(spot![0]!, spot![1]!);
  await expect(pop(page)).toHaveCount(0);
});
