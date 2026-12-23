import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createAnalyticsHousehold, makeUser, type AnalyticsFixture } from "./analytics-fixtures";
import { measureLayout } from "./layout-measure";
import { PASSWORD, streamSettled, expectNoSidewaysScroll } from "./helpers";

/* Phase 3.1 layout, print and state regressions, measured in the browser (not screenshots).
 * Uses a fictional DEMONSTRATION household (households.is_demonstration = true; synthetic
 * telemetry, labelled on every page). Isolated jk_e2e database only. */

test.describe.configure({ timeout: 360_000 });
const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const tag = Date.now().toString(36);
let demo: AnalyticsFixture;
let offline: AnalyticsFixture;
const LONG_EMAIL = `priya.venkataramanan.family.account.${tag}@long-example-household-domain.test`;
const MANAGE = ["/app/manage", "/app/manage/family", "/app/manage/device?range=7d", "/app/manage/analytics?range=7d", "/app/manage/activity", "/app/manage/reports?range=7d"];
// a past custom period (whole IST days ending yesterday): figures cannot drift between page loads
const istDay = (offsetDays: number) => new Date(Date.now() + 5.5 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
const PAST = `range=custom&from=${istDay(-2)}&to=${istDay(-1)}`;

test.beforeAll(async () => {
  demo = await createAnalyticsHousehold(sql, { tag: `demo${tag}`, householdName: "Sharma family, Basavanagudi (demonstration)", adminName: "Kavya Sharma",
    memberName: "Arjun Sharma", demonstration: true, deviceName: "Kitchen sensor (demo)" });
  const long = await makeUser(sql, LONG_EMAIL, "Priya Venkataramanan");
  await sql`insert into public.household_members (household_id, user_id, role) values (${demo.hid}, ${long}, 'member')`;
  for (let i = 0; i < 40; i++) {
    await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome, created_at)
      values (${demo.adminId}, 'user', ${demo.hid}, 'invitation.create', 'ok', now() - ${i + 1} * interval '1 hour')`;
  }
  // a second household whose device went offline two hours ago with valid last-reported sensors,
  // and an incident that started ten days ago and is still active
  offline = await createAnalyticsHousehold(sql, { tag: `off${tag}`, householdName: "Iyer family (demonstration)", adminName: "Meera Iyer",
    memberName: "Rahul Iyer", demonstration: true, deviceName: "Hall sensor (demo)" });
  await sql`update public.devices set last_seen_at = now() - interval '2 hours' where id = ${offline.deviceId}`;
  await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at)
    values (${offline.hid}, ${offline.deviceId}, 'SENSOR_FAULT', 'warning', false, 'active', now() - interval '10 days')`;
});
test.afterAll(async () => { await sql.end(); });

async function login(page: Page, email: string, opts: { locale?: string; largeText?: boolean } = {}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "manage", "family", "device", "analytics", "activity", "reports"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
  expect((await page.request.patch("/api/me", { data: { locale: opts.locale ?? "en", largeText: opts.largeText ?? false }, headers: { origin } })).ok()).toBeTruthy();
}
async function expectFits(page: Page, label: string) {
  const m = await measureLayout(page);
  expect(m.scrollWidth, `${label}: document wider than viewport; ${[...m.offenders, ...m.textSpill].join(" | ")}`).toBeLessThanOrEqual(m.viewport + 1);
  expect([...m.chartsOutside, ...m.cardsOutside], label).toEqual([]);
}

test("all six management sections in three languages: fit the screen, charts stay in their cards, no axe violations", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, demo.adminEmail, { locale });
    for (const [w, h] of [[390, 844], [1280, 900]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of MANAGE) {
        await page.goto(p);
        await expect(page.locator("#main h1").first()).toBeVisible();
        await expect(page.locator("[data-demo-banner]")).toBeVisible();              // synthetic data is labelled everywhere
        await expectFits(page, `${locale} ${w} ${p}`);
        if (w === 390) {
          const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
          expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${locale} ${p}`).toEqual([]);
        }
      }
    }
  }
});

test("13 viewports including landscape, and larger-text mode", async ({ page }) => {
  const sizes = [[320, 568], [360, 740], [375, 667], [390, 844], [412, 915], [430, 932], [600, 960], [768, 1024], [820, 1180], [1024, 768], [1280, 800], [1920, 1080], [844, 390]];
  for (const largeText of [false, true]) {
    await login(page, demo.adminEmail, { largeText });
    for (const [w, h] of largeText ? [[320, 568], [390, 844], [844, 390], [1280, 800]] : sizes) {
      await page.setViewportSize({ width: w!, height: h! });
      for (const p of ["/app/manage/reports?range=7d", "/app/manage/analytics?range=7d", "/app/manage/device?range=7d", "/app/manage/family"]) {
        await page.goto(p);
        await expectFits(page, `${largeText ? "large text " : ""}${w}x${h} ${p}`);
      }
    }
  }
});

test("screen and print are separate: the screen report is unchanged after print media", async ({ page }) => {
  await login(page, demo.adminEmail);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/reports?range=7d");
  await expectFits(page, "screen before print");
  const before = await page.locator("svg.recharts-surface").first().boundingBox();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText(/opens the print layout/)).toBeVisible();
  await expect(page.locator(".app-header")).toBeHidden();
  await expect(page.locator("[data-section-nav]")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByText(/opens the print layout/)).toBeHidden();
  await expectFits(page, "screen after print");
  expect(await page.locator("svg.recharts-surface").first().boundingBox()).toEqual(before);
});

test("A4 print document: fits the A4 content width, no controls in print, same pagination from phone and desktop", async ({ page, browser }) => {
  await login(page, demo.adminEmail);
  // screen preview on a phone: scaled to fit, no sideways document scrolling
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/print/household-report?range=7d`);
  await expect(page.locator("[data-report-sheet]")).toBeVisible();
  await expectNoSidewaysScroll(page, "print preview on a phone:");
  // print layout at the A4 content width (210 mm - 2 x 14 mm = 182 mm = 688 CSS px)
  await page.setViewportSize({ width: 688, height: 1000 });
  await page.emulateMedia({ media: "print" });
  const pr = await page.evaluate(() => {
    const sheet = document.querySelector("[data-report-sheet]")!.getBoundingClientRect();
    const out: string[] = [];
    document.querySelectorAll("[data-report-sheet] svg.recharts-surface, [data-report-sheet] figure, [data-report-sheet] table").forEach((e) => {
      const b = e.getBoundingClientRect();
      if (b.width > 0 && (b.left < sheet.left - 1 || b.right > sheet.right + 1)) out.push(`${e.tagName} ${Math.round(b.left)}..${Math.round(b.right)}`);
    });
    const visibleControls = [...document.querySelectorAll("button, nav, [data-print-button]")].filter((e) => (e as HTMLElement).offsetParent !== null)
      .map((e) => `${e.tagName.toLowerCase()}.${String((e as HTMLElement).className).slice(0, 50)} "${(e.textContent ?? "").trim().slice(0, 30)}"`);
    const visibleButtons = visibleControls.length;
    return { sheetWidth: Math.round(sheet.width), out, visibleButtons, visibleControls, zoom: getComputedStyle(document.querySelector(".a4-zoom")!).zoom };
  });
  expect(pr.sheetWidth, "the report uses the page width in print").toBeGreaterThanOrEqual(680);
  expect(pr.out).toEqual([]);
  expect(pr.visibleButtons, pr.visibleControls.join(" | ")).toBe(0);
  expect(pr.zoom).toBe("1");
  await expect(page.getByText(/not a safety certificate/).first()).toBeVisible();
  await expect(page.getByText(/synthetic/i).first()).toBeVisible();
  // pagination is the same whether printed from a phone-sized or a desktop-sized window
  const pages: number[] = [];
  for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const ctx = await browser.newContext({ viewport: vp, storageState: await page.context().storageState() });
    const p2 = await ctx.newPage();
    await p2.goto(`/print/household-report?range=7d`);
    await expect(p2.locator("[data-report-sheet]")).toBeVisible();
    const pdf = await p2.pdf({ format: "A4", preferCSSPageSize: true, printBackground: true });
    pages.push((pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length);
    await ctx.close();
  }
  expect(pages[0]).toBe(pages[1]);
  expect(pages[0]).toBeGreaterThanOrEqual(3);
  expect(pages[0]).toBeLessThanOrEqual(8);
});

test("one report, one snapshot: screen report and A4 document show the same figures", async ({ page }) => {
  await login(page, demo.adminEmail);
  await page.setViewportSize({ width: 1280, height: 900 });
  const values = async (url: string, valueSel: string) => {
    await page.goto(url);
    const out: Record<string, string> = {};
    for (const m of ["monitored", "interruptions", "incidents", "ack-median"]) out[m] = (await page.locator(`[data-metric="${m}"] ${valueSel}`).first().innerText()).trim();
    return out;
  };
  const screen = await values(`/app/manage/reports?${PAST}`, "span:nth-child(2)");
  const print = await values(`/print/household-report?${PAST}`, ".print-tile-value");
  expect(print).toEqual(screen);
  expect(screen.monitored).toMatch(/%/);
});

test("the A4 report shows identical figures in English, Kannada and Hindi for the same data and period (Phase 5.1)", async ({ page }) => {
  // every number in every headline tile, with Kannada and Devanagari digits normalised to 0-9
  const norm = (x: string) => x.replace(/[೦-೯]/g, (c) => String(c.charCodeAt(0) - 0x0CE6)).replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x0966));
  const figures = async (locale: string) => {
    await login(page, demo.adminEmail, { locale });
    await page.goto(`/print/household-report?${PAST}`);
    const tiles = page.locator("[data-metric] .print-tile-value");
    expect(await tiles.count()).toBeGreaterThanOrEqual(4);
    const out: Record<string, string[]> = {};
    for (const el of await page.locator("[data-metric]").all()) {
      const key = await el.getAttribute("data-metric");
      const v = el.locator(".print-tile-value");
      if (!key || !(await v.count())) continue;
      out[key] = norm(await v.first().innerText()).match(/\d+(?:[.,]\d+)?/g) ?? [];
    }
    return out;
  };
  const en = await figures("en");
  expect(Object.keys(en).length).toBeGreaterThanOrEqual(4);
  expect(await figures("kn")).toEqual(en);
  expect(await figures("hi")).toEqual(en);
});

test("device status: offline device is not presented as monitoring; active alerts stay visible in any period", async ({ page }) => {
  await login(page, offline.adminEmail);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/device?range=24h");
  await streamSettled(page);   // a hidden streamed copy would make the strict locator see two elements
  await expect(page.locator('[data-metric="monitoring-now"]')).toContainText("the device is offline");
  await expect(page.getByText("Last reported sensor condition").filter({ visible: true })).toHaveCount(1);   // streamed reveal: see phase3-analytics
  await expect(page.getByText("Last reported sensor condition")).toHaveCount(1);
  await page.goto("/app/manage/analytics?range=24h");
  await streamSettled(page);
  await expect(page.locator('[data-metric="active-now"]')).toContainText("Active alerts right now: 1");
});

test("long names and emails wrap (readable on touch screens); the bottom bar never covers content", async ({ page }) => {
  await login(page, demo.adminEmail);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/app/manage/family");
  const emails = page.getByText(LONG_EMAIL);
  await expect(emails.first()).toBeVisible();
  for (const e of await emails.all()) {
    if (!(await e.isVisible())) continue;
    const clipped = await e.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === "ellipsis");
    expect(clipped, "the full address is readable without hovering").toBe(false);
  }
  await expectFits(page, "family 320");
  // the fixed bottom navigation: content is padded, so the last element can scroll above it
  await page.goto("/app/manage/reports?range=7d");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const { lastBottom, navTop } = await page.evaluate(() => {
    const items = [...document.querySelectorAll("#main > * *")].filter((e) => (e as HTMLElement).offsetParent !== null);
    const last = items.at(-1)!.getBoundingClientRect();
    return { lastBottom: last.bottom, navTop: document.querySelector("nav.bottom-nav")!.getBoundingClientRect().top };
  });
  expect(lastBottom).toBeLessThanOrEqual(navTop + 1);
});

test("loading and offline states", async ({ page, context }) => {
  await login(page, demo.adminEmail);
  await page.setViewportSize({ width: 390, height: 844 });
  // loading: slow the server response of a client-side navigation; the skeleton appears, never numbers
  await page.goto("/app/manage");
  await page.route(/_rsc=/, async (r) => { await new Promise((res) => setTimeout(res, 1500)); await r.continue(); });
  await page.getByRole("link", { name: "Analytics" }).first().click();
  await expect(page.locator('[aria-busy="true"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gas sensors" })).toBeVisible({ timeout: 20_000 });
  await page.unroute(/_rsc=/);
  // offline: loading older activity fails with a message instead of stale or made-up data
  await page.goto("/app/manage/activity");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Show older activity" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not load more activity" })).toBeVisible();
  await context.setOffline(false);
});

test("guards: members and visitors cannot open management pages or the print document", async ({ page, playwright, baseURL }) => {
  await login(page, demo.memberEmail);
  for (const p of [...MANAGE, "/print/household-report?range=7d"]) {
    await page.goto(p);
    await expect(page, p).toHaveURL(/\/app\/?$/);
  }
  const anon = await playwright.request.newContext({ baseURL });
  const r = await anon.get("/print/household-report?range=7d", { maxRedirects: 0 });
  expect([302, 303, 307, 308]).toContain(r.status());
  expect(r.headers()["location"]).toMatch(/\/auth\/login/);
  await anon.dispose();
});
