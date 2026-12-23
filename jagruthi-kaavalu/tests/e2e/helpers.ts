import { expect, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
export const PASSWORD = "kaavalu2026";
export const seedInfo = () => JSON.parse(fs.readFileSync(path.join(os.tmpdir(), "jk-e2e-seed.json"), "utf8")) as { physId: string; secret: string; code: string; invToken: string };

/** Logs in through the real form. Tours are marked done first so they don't cover the page. */
export async function login(page: Page, email: string) {
  await page.goto("/auth/login");
  await page.getByLabel(/email|ಇಮೇಲ್|ईमेल/i).fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[class*='btn-primary']").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/auth"));
}

export async function skipTours(page: Page, keys: string[]) {
  for (const tour of keys) {
    const r = await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin: new URL(page.url()).origin } });
    expect(r.ok()).toBeTruthy();
  }
}

/** Page width against the DEVICE width the test set. Phase 5.1: on a mobile device (the Pixel 7 profile),
 *  a page wider than the screen makes the browser widen its layout viewport and zoom out, so
 *  window.innerWidth and documentElement.clientWidth grow with the overflow and a comparison against them
 *  passes. `layout` reports that widened viewport; it must equal the device width. */
export async function pageWidths(page: Page) {
  const device = page.viewportSize()!.width;
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, layout: document.documentElement.clientWidth }));
  return { ...o, device };
}
export async function expectNoSidewaysScroll(page: Page, label = "") {
  const o = await pageWidths(page);
  expect(o.layout, `${label} layout viewport widened to ${o.layout}px on a ${o.device}px screen (the page overflows and the browser zoomed out)`).toBeLessThanOrEqual(o.device + 1);
  expect(o.sw, `${label} horizontal overflow: scrollWidth ${o.sw} > ${o.device}`).toBeLessThanOrEqual(o.device + 1);
}
export async function noHorizontalOverflow(page: Page) {
  await expectNoSidewaysScroll(page, "page should not scroll sideways:");
}

/** Waits until React has revealed every streamed Suspense segment. React 19.3 batches reveals (next frame
 *  or a ~300 ms throttle), so right after navigation a hidden <div id="S:n"> can still hold a copy of the
 *  page, and a strict id locator would see two elements. Use before strict id-based assertions. */
export async function streamSettled(page: Page) {
  await expect(page.locator("div[hidden][id^='S:']")).toHaveCount(0);
}
