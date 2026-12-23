/* Captures representative screenshots of the running app for design review.
 *
 *   npx tsx scripts/capture-screens.ts <label> [baseUrl]
 *
 * Point it at a server that uses an ISOLATED database seeded with the demo accounts
 * (e.g. jk_e2e via the Playwright global setup), never your personal development data.
 * Tours are marked as seen first so they do not cover the page. Output goes to
 * docs/reports/screenshots/<label>/. Demo accounts only: no real personal data. */
import fs from "node:fs";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";

const label = process.argv[2] ?? "current";
const base = process.argv[3] ?? "http://localhost:3100";
const PASSWORD = "kaavalu2026"; // local demo password created by scripts/seed.ts; never a production credential
const out = path.join("docs", "reports", "screenshots", label);
fs.mkdirSync(out, { recursive: true });

const VIEWPORTS = { phone: { width: 390, height: 844 }, small: { width: 320, height: 640 }, desktop: { width: 1440, height: 900 } } as const;

async function shot(page: Page, name: string) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
  console.log("captured", name);
}

/** Dev servers compile on first visit and may abort the first navigation, so retry. */
async function go(page: Page, url: string) {
  for (let i = 0; ; i++) {
    try {
      const r = await page.goto(base + url, { waitUntil: "load", timeout: 90_000 });
      if (r && r.status() >= 500 && i < 3) throw new Error(`HTTP ${r.status()}`);
      return;
    } catch (e) { if (i >= 3) throw e; await page.waitForTimeout(2000); }
  }
}

async function login(page: Page, email: string) {
  await go(page, "/auth/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type='submit'], form button.btn-primary").first().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/auth"), { timeout: 30_000 });
  for (const tour of ["home", "alerts", "history", "help", "profile", "manage", "practice"]) {
    await page.request.post(`${base}/api/me/tutorials`, { data: { tour, step: 0, completed: true }, headers: { origin: base } }).catch(() => {});
  }
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
try {
  for (const [vp, size] of Object.entries(VIEWPORTS)) {
    const anon = await browser.newPage({ viewport: size, deviceScaleFactor: vp === "desktop" ? 1 : 2 });
    for (const [name, url] of [["welcome", "/"], ["login", "/auth/login"], ["register", "/auth/register"], ["register-form", "/auth/register?path=new"], ["check-email", "/auth/check-email?email=demo%40jk.local"]] as const) {
      await go(anon, url);
      await shot(anon, `${vp}-${name}`);
      if (vp !== "phone") break; // only the welcome screen at the other sizes
    }
    await anon.close();

    const page = await browser.newPage({ viewport: size, deviceScaleFactor: vp === "desktop" ? 1 : 2 });
    await login(page, "ravi@jk.local");
    const routes = vp === "phone" ? ["/app", "/app/alerts", "/app/history", "/app/help", "/app/profile"] : ["/app", "/app/help"];
    for (const r of routes) { await go(page, r); await shot(page, `${vp}-${r.replaceAll("/", "_").slice(1) || "root"}`); }
    await page.close();
  }
  const admin = await browser.newPage({ viewport: VIEWPORTS.phone, deviceScaleFactor: 2 });
  await login(admin, "admin@jk.local");
  for (const r of ["/app", "/app/manage", "/app/manage/family"]) { await go(admin, r); await shot(admin, `admin-${r.replaceAll("/", "_").slice(1)}`); }
  await admin.close();
} finally {
  await browser.close();
}
