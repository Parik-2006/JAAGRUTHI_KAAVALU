import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, expectNoSidewaysScroll } from "./helpers";

/* Phase 1.1 verification: responsive layout, accessibility (axe, WCAG 2.2 A/AA), languages,
 * larger text, reduced motion, tours, focus behaviour, PWA manifest and offline fallback.
 * Runs against the production server of `npm run test:e2e` and the isolated jk_e2e data.
 * Named so it runs before flows.spec.ts changes household state (practice emergency).
 * Set SHOTS=1 to save screenshots to docs/reports/screenshots/phase-1-1/. */

const SHOTS = process.env.SHOTS === "1";
const shotDir = path.join("docs", "reports", "screenshots", "phase-1-1");
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.waitForTimeout(500);                                  // let entrance animations finish
  await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false });
}

async function apiLogin(page: Page, email: string, tours = true) {
  const origin = new URL(page.url() === "about:blank" ? "http://localhost:3100" : page.url()).origin;
  await page.goto("/auth/login");
  const r = await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } });
  expect(r.ok()).toBeTruthy();
  if (tours) for (const tour of ["home", "alerts", "history", "help", "profile", "manage", "practice"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
}
const setPrefs = (page: Page, body: Record<string, unknown>) =>
  page.request.patch("/api/me", { data: body, headers: { origin: new URL(page.url()).origin } });

const VIEWPORTS: [string, number, number][] = [
  ["320", 320, 640], ["360", 360, 780], ["375", 375, 667], ["390", 390, 844], ["393", 393, 852], ["414", 414, 896], ["430", 430, 932],
  ["768", 768, 1024], ["1024", 1024, 768], ["1440", 1440, 900], ["landscape-844", 844, 390], ["landscape-667", 667, 375],
];
const APP_PAGES = ["/app", "/app/alerts", "/app/history", "/app/help", "/app/profile"];

async function noHorizontalOverflow(page: Page) {
  await expectNoSidewaysScroll(page);
}
async function navDoesNotCoverContent(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});        // content that loads after render (e.g. session count)
  const r = await page.evaluate(async () => {
    // scroll to the bottom until the page height stops changing, then measure
    for (let i = 0, h = -1; i < 10 && h !== document.documentElement.scrollHeight; i++) {
      h = document.documentElement.scrollHeight;
      window.scrollTo(0, h);
      await new Promise((res) => setTimeout(res, 150));
    }
    const nav = document.querySelector("nav.bottom-nav") as HTMLElement | null;
    const main = document.getElementById("main");
    if (!nav || !main || getComputedStyle(nav).position !== "fixed") return null;
    const kids = [...main.querySelectorAll("*")].filter((e) => (e as HTMLElement).offsetParent && e.getBoundingClientRect().height > 0);
    const last = Math.max(...kids.map((e) => e.getBoundingClientRect().bottom));
    return { last, navTop: nav.getBoundingClientRect().top };
  });
  if (r) expect(r.last, "bottom navigation covers page content").toBeLessThanOrEqual(r.navTop + 1);
}

test.describe("responsive layouts", () => {
  test.describe.configure({ timeout: 300_000 });   // 12 viewports x 5 pages, each waiting for a stable layout
  test("welcome and login at every width; Get started in the first screen on phones", async ({ page }) => {
    for (const [name, width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await noHorizontalOverflow(page);
      const box = await page.getByRole("link", { name: "Get started" }).boundingBox();
      if (width < 768 && height >= 640) expect(box!.y + box!.height, `Get started below the fold at ${name}`).toBeLessThanOrEqual(height);
      if (["320", "390", "1440", "landscape-844"].includes(name)) await shot(page, `welcome-${name}`);
      await page.goto("/auth/login");
      await noHorizontalOverflow(page);
    }
  });

  test("household pages at every width: no overflow, navigation never covers content", async ({ page }) => {
    await apiLogin(page, "ravi@jk.local");
    for (const [name, width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      for (const p of APP_PAGES) {
        await page.goto(p);
        await expect(page.locator("#main h1").first()).toBeVisible();
        await noHorizontalOverflow(page);
        await navDoesNotCoverContent(page);
        if (["320", "390", "768", "1440", "landscape-844"].includes(name) && (p === "/app" || name === "390")) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await shot(page, `${p.replaceAll("/", "_").slice(1)}-${name}`);
        }
      }
    }
  });
});

test.describe("accessibility (axe, WCAG 2.2 A/AA)", () => {
  const results: Record<string, unknown[]> = {};
  test.afterAll(() => {
    fs.mkdirSync("test-results", { recursive: true });
    fs.writeFileSync(path.join("test-results", "axe-summary.json"), JSON.stringify(results, null, 2));
  });
  // Measure the final rendered state, not a frame of an entrance animation (opacity < 1).
  test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: "reduce" }); });
  const scan = async (page: Page, label: string) => {
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
    results[label] = r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
    return r.violations;
  };
  test("public pages", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const p of ["/", "/auth/login", "/auth/register", "/auth/register?path=new", "/auth/forgot", "/auth/check-email?email=demo%40jk.local"]) {
      await page.goto(p);
      expect(await scan(page, p), `axe violations on ${p}`).toEqual([]);
    }
  });
  test("household and admin pages", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await apiLogin(page, "admin@jk.local");
    for (const p of [...APP_PAGES, "/app/manage", "/app/manage/family", "/app/manage/device"]) {
      await page.goto(p);
      await expect(page.locator("#main h1").first()).toBeVisible();
      expect(await scan(page, `admin ${p}`), `axe violations on ${p}`).toEqual([]);
    }
  });
});

test("administrator header (Kannada, extra Manage action) fits at 320px", async ({ page }) => {
  await apiLogin(page, "admin@jk.local");
  await page.setViewportSize({ width: 320, height: 640 });
  for (const p of ["/app", "/app/manage", "/app/profile"]) {
    await page.goto(p);
    await noHorizontalOverflow(page);
    const manage = page.locator("header a[href='/app/manage'], header a[href='/app']").first();
    const box = (await manage.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await page.goto("/app"); await shot(page, "admin-kn-320");
});

test("Kannada and Hindi: navigation labels fit and pages do not overflow", async ({ page }) => {
  await apiLogin(page, "ravi@jk.local");
  for (const locale of ["kn", "hi"]) {
    await setPrefs(page, { locale });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 760 });
      for (const p of APP_PAGES) {
        await page.goto(p);
        expect(await page.evaluate(() => document.documentElement.lang)).toBe(locale);
        await noHorizontalOverflow(page);
        const clipped = await page.$$eval("nav.bottom-nav .nav-label", (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent));
        expect(clipped, `clipped nav labels (${locale}, ${width}px)`).toEqual([]);
      }
      if (width === 320) { await page.goto("/app"); await shot(page, `app-${locale}-320`); }
    }
  }
  await setPrefs(page, { locale: "en" });
});

test("larger text preference scales the UI without overflow", async ({ page }) => {
  await apiLogin(page, "ravi@jk.local");
  await setPrefs(page, { largeText: true });
  await page.setViewportSize({ width: 360, height: 780 });
  for (const p of APP_PAGES) {
    await page.goto(p);
    expect(await page.evaluate(() => document.documentElement.classList.contains("large-text"))).toBe(true);
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeGreaterThan(17);
    await noHorizontalOverflow(page);
    await navDoesNotCoverContent(page);
  }
  await page.goto("/app"); await shot(page, "app-large-text-360");
  await setPrefs(page, { largeText: false });
});

test("reduced motion disables entrance animations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const dur = await page.$eval(".fade-up", (e) => parseFloat(getComputedStyle(e).animationDuration));
  expect(dur).toBeLessThan(0.01);
});

test("tour: popover stays inside small viewports, steps advance, tap outside closes", async ({ page }) => {
  await apiLogin(page, "meena@jk.local", false);
  await setPrefs(page, { locale: "en" });
  for (const [w, h] of [[320, 640], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.request.delete("/api/me/tutorials", { headers: { origin: new URL(page.url()).origin } });
    await page.goto("/app");
    const pop = page.locator(".driver-popover");
    await expect(pop).toBeVisible({ timeout: 15_000 });            // auto-starts once for a new user
    for (let i = 0; i < 2; i++) {
      // driver.js re-renders the popover between steps: wait until it is placed before measuring
      await expect(pop).toBeVisible();
      await expect.poll(async () => !!(await pop.boundingBox())).toBe(true);
      await page.waitForTimeout(400);
      const b = (await pop.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(w + 1);
      expect(b.y).toBeGreaterThanOrEqual(0); expect(b.y + b.height).toBeLessThanOrEqual(h + 1);
      if (i === 0) await shot(page, `tour-${w}`);
      await page.locator(".driver-popover-next-btn").click();
    }
    await page.mouse.click(4, 4);                                  // tap outside the highlight
    await expect(pop).toHaveCount(0);
  }
  await page.goto("/app");                                         // seen tours do not reappear
  await page.waitForTimeout(1500);
  await expect(page.locator(".driver-popover")).toHaveCount(0);
  await setPrefs(page, { locale: "hi" });                          // restore meena's seeded language for later suites
});

test("focus ring: none after pointer selection, visible for keyboard", async ({ page }) => {
  await apiLogin(page, "ravi@jk.local");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  await page.locator("nav.bottom-nav a[href='/app/alerts']").click();
  await page.waitForURL("**/app/alerts");
  const afterClick = await page.evaluate(() => { const a = document.activeElement as HTMLElement; return { fv: a.matches(":focus-visible"), outline: getComputedStyle(a).outlineStyle }; });
  expect(afterClick.fv && afterClick.outline !== "none").toBe(false);
  await page.keyboard.press("Tab");
  const kb = await page.evaluate(() => { const a = document.activeElement as HTMLElement; const s = getComputedStyle(a); return { fv: a.matches(":focus-visible"), style: s.outlineStyle, w: s.outlineWidth }; });
  expect(kb.fv).toBe(true); expect(kb.style).toBe("solid"); expect(kb.w).toBe("2px");
});

test("PWA manifest and icons", async ({ request }) => {
  const r = await request.get("/manifest.webmanifest");
  expect(r.ok()).toBeTruthy();
  const m = await r.json();
  expect(m.display).toBe("standalone"); expect(m.start_url).toBe("/app");
  expect(m.theme_color).toBe("#F5F0E4"); expect(m.background_color).toBe("#F5F0E4");
  const purposes = new Set<string>();
  for (const icon of m.icons as { src: string; sizes: string; purpose: string }[]) {
    const res = await request.get(icon.src);
    expect(res.ok(), icon.src).toBeTruthy();
    expect(res.headers()["content-type"]).toContain("image/png");
    const buf = await res.body();                                   // PNG IHDR width/height
    expect(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`).toBe(icon.sizes);
    purposes.add(icon.purpose);
  }
  expect([...purposes].sort()).toEqual(["any", "maskable"]);
  expect((await request.get("/pwa/apple-touch-icon.png")).ok()).toBeTruthy();
  expect((await request.get("/icons/icon.svg")).ok()).toBeTruthy();
});

test("offline fallback shows the leak safety steps", async ({ page, context }) => {
  await page.goto("/auth/login");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();                                             // now controlled by the service worker
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.goto("/app/history").catch(() => {});                // navigation fails; the SW answers with /offline
  await expect(page.getByRole("heading", { name: "If you suspect a gas leak" })).toBeVisible();
  await expect(page.getByRole("link", { name: /1906/ })).toHaveAttribute("href", "tel:1906");
  await expect(page.getByText("Application error")).toHaveCount(0);  // the page hydrated from cached assets
  await shot(page, "offline-390");
  await context.setOffline(false);
});
