import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page, type PlaywrightWorkerArgs } from "@playwright/test";
import { createAnalyticsHousehold, makeUser } from "./analytics-fixtures";
import { measureLayout } from "./layout-measure";
import { PASSWORD, expectNoSidewaysScroll } from "./helpers";

/* Phase 3 SECURITY and behaviour tests for household analytics, reports and exports.
 * Fixture household D is ADVERSARIAL on purpose: its administrator's display name is a CSV
 * formula-injection probe and its member's display name is an HTML/script payload. It is never
 * used for screenshots (those use the fictional demonstration household in
 * phase3-1-screenshots.spec.ts). Household E is a second household for isolation checks.
 * All telemetry is SYNTHETIC; everything lives in the isolated jk_e2e database. */

test.describe.configure({ timeout: 300_000 });
const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const tag = Date.now().toString(36);
const XSS_NAME = '<img src=x onerror="window.__xss=1">Mallory';
const emails = { dadmin: "", dmember: "", eadmin: `eadmin.${tag}@p3.test` };
const mail = (n: keyof typeof emails) => emails[n];
const fx = {} as Record<"hidD" | "adminD" | "memberD" | "devD" | "hidE" | "adminE", string>;

test.beforeAll(async () => {
  const d = await createAnalyticsHousehold(sql, { tag: `sec${tag}`, householdName: "Security fixture household", adminName: '=HYPERLINK("http://x")',
    memberName: XSS_NAME, demonstration: false, deviceName: "Security fixture sensor" });
  Object.assign(fx, { hidD: d.hid, adminD: d.adminId, memberD: d.memberId, devD: d.deviceId });
  emails.dadmin = d.adminEmail; emails.dmember = d.memberEmail;
  fx.adminE = await makeUser(sql, emails.eadmin, "Admin E");
  const [e] = await sql`insert into public.households (name, created_by) values ('Household E private', ${fx.adminE}) returning id`;
  fx.hidE = e!.id;
  await sql`insert into public.household_members (household_id, user_id, role) values (${fx.hidE}, ${fx.adminE}, 'admin')`;
  // the member performs an audited action, so the HTML payload appears in the activity timeline
  await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome) values (${fx.memberD}, 'user', ${fx.hidD}, 'alert.acknowledge', 'ok')`;
});
test.afterAll(async () => { await sql.end(); });

async function as(pw: PlaywrightWorkerArgs["playwright"], baseURL: string, email: string | null): Promise<APIRequestContext> {
  const ctx = await pw.request.newContext({ baseURL, extraHTTPHeaders: { origin: new URL(baseURL).origin } });
  if (email) expect((await ctx.post("/api/auth/login", { data: { email, password: PASSWORD } })).ok(), `login ${email}`).toBeTruthy();
  return ctx;
}

test("analytics API: administrator only, own household, validated periods, honest figures", async ({ playwright, baseURL }) => {
  const anon = await as(playwright, baseURL!, null);
  expect((await anon.get("/api/household/analytics")).status()).toBe(401);
  expect((await anon.get("/api/household/export/readings")).status()).toBe(401);
  const m = await as(playwright, baseURL!, mail("dmember"));
  for (const p of ["/api/household/analytics?range=7d", "/api/household/analytics?range=bogus", "/api/household/activity", "/api/household/export/readings?range=7d"]) {
    expect((await m.get(p)).status(), p).toBe(403);               // authority before validation
  }
  const a = await as(playwright, baseURL!, mail("dadmin"));
  for (const [p, c] of [["?range=bogus", 422], ["?range=custom&from=2026-02-30&to=2026-03-01", 422], ["?range=custom&from=2026-01-01&to=2026-03-01", 422],
    ["?range=custom&from=2099-01-01&to=2099-01-02", 422], ["?range=7d&source=everything", 422]] as const) {
    expect((await a.get(`/api/household/analytics${p}`)).status(), p).toBe(c);
  }
  const r = await a.get("/api/household/analytics?range=7d");
  expect(r.status()).toBe(200);
  expect(r.headers()["cache-control"]).toContain("no-store");
  const body = (await r.json()).data;
  expect(body.source).toBe("physical");
  expect(body.device.serial).toMatch(/…/);                              // serial redacted
  expect(JSON.stringify(body)).not.toMatch(/secret|token|endpoint|p256dh/i);
  const c = body.coverage;
  expect(c.reason).toBeNull();
  expect(c.interruptions).toBeGreaterThanOrEqual(1);
  expect(c.longestGapMs).toBeGreaterThan(3.9 * 3600_000);               // the 4-hour fixture gap
  expect(c.monitoredPct).toBeLessThan(100);
  expect(body.alerts.total).toBe(1);
  expect(body.alerts.ack).toMatchObject({ acknowledged: 1, medianMs: 90_000 });
  // follows this server's configuration (.env.local), so the suite stays valid once the owner adds VAPID keys
  expect(body.notifications.pushConfigured).toBe(!!(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY));
  expect(body.notifications.reasons).toEqual([{ reason: "not_configured", n: 1 }]);
  // household E sees nothing of D
  const e = await as(playwright, baseURL!, mail("eadmin"));
  const eb = (await (await e.get("/api/household/analytics?range=7d")).json()).data;
  expect(eb.device).toBeNull();
  expect(eb.alerts.total).toBe(0);
  expect(eb.coverage).toEqual({ reason: "no_device" });
  const ea = (await (await e.get("/api/household/activity")).json()).data;
  expect(ea.items.every((x: { action: string }) => x.action !== "household.rename")).toBe(true);
  expect((await e.get("/api/household/activity?cursor=x")).status()).toBe(422);
  for (const ctx of [anon, m, a, e]) await ctx.dispose();
});

test("CSV exports: private download, household-scoped, formula-safe, bounded", async ({ playwright, baseURL }) => {
  const a = await as(playwright, baseURL!, mail("dadmin"));
  expect((await a.get("/api/household/export/passwords?range=7d")).status()).toBe(404);
  expect((await a.get("/api/household/export/readings?range=custom&from=2026-01-01&to=2026-12-31")).status()).toBe(422);
  const r = await a.get("/api/household/export/readings?range=24h");
  expect(r.status()).toBe(200);
  const h = r.headers();
  expect(h["content-type"]).toContain("text/csv");
  expect(h["cache-control"]).toBe("private, no-store");
  expect(h["content-disposition"]).toMatch(/^attachment; filename="jagruthi-kaavalu_readings_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"$/);
  const csv = await r.text();
  const lines = csv.trim().split("\r\n");
  expect(lines[0]).toContain("mq6_raw_adc_0_4095");
  expect(lines[0]).not.toMatch(/ppm/i);
  expect(lines.length).toBeGreaterThan(2000);                       // ~24 h of 30 s fixture readings
  const act = await (await a.get("/api/household/export/activity?range=7d")).text();
  expect(act).toContain(`"'=HYPERLINK(""http://x"")"`);             // formula neutralised and quoted
  expect(act).not.toMatch(/(^|,)=HYPERLINK/m);
  const alerts = await (await a.get("/api/household/export/alerts?range=7d")).text();
  expect(alerts.split("\r\n")[1]).toContain("POSSIBLE_LEAK");
  expect(alerts).toContain(",real,");
  const e = await as(playwright, baseURL!, mail("eadmin"));
  expect((await (await e.get("/api/household/export/readings?range=7d")).text()).trim().split("\r\n").length).toBe(1);   // header only
  expect((await sql`select count(*)::int n from public.audit_logs where household_id = ${fx.hidD} and action = 'household.export'`)[0]!.n).toBeGreaterThanOrEqual(3);
  await a.dispose(); await e.dispose();
});

async function loginUi(page: Page, email: string, locale = "en") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "manage", "family", "device", "analytics", "activity", "reports"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
  await page.request.patch("/api/me", { data: { locale }, headers: { origin } });
}
async function noOverflow(page: Page) {
  await expectNoSidewaysScroll(page);
}
const PAGES = ["/app/manage", "/app/manage/analytics?range=7d", "/app/manage/device?range=7d", "/app/manage/activity", "/app/manage/reports?range=7d"];

test("dashboard pages in English, Kannada and Hindi: content, no overflow, no axe violations", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await loginUi(page, mail("dadmin"), locale);
    for (const [w, h] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of PAGES) {
        await page.goto(p);
        await expect(page.locator("#main h1").first()).toBeVisible();
        await noOverflow(page);
        if (w === 390) {
          const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
          expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${locale} ${p}`).toEqual([]);
        }
      }
    }
  }
});

test("analytics content: raw ADC, gaps, practice separation, period switching and the report", async ({ page }) => {
  await loginUi(page, mail("dadmin"));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app/manage/analytics?range=7d");
  await expect(page.getByText("Gas sensor readings (highest per interval)").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByText("Gas sensor readings (highest per interval)")).toHaveCount(1);
  await expect(page.getByText(/not gas concentrations/)).toBeVisible();
  await expect(page.getByText(/ppm/i)).toHaveCount(0);
  await expect(page.getByText("Longest interruptions")).toBeVisible();
  await expect(page.getByText("Push notifications are not configured on this server", { exact: false }).first()).toBeVisible();
  await page.getByRole("link", { name: "Last 24 hours" }).click();
  await expect(page).toHaveURL(/range=24h/);
  await expect(page.getByRole("link", { name: "Last 24 hours" })).toHaveAttribute("aria-current", "true");
  await page.goto("/app/manage/analytics?range=custom&from=2026-02-30&to=2026-03-01");
  await expect(page.getByText("This period cannot be shown")).toBeVisible();
  // the table alternative
  await page.goto("/app/manage/analytics?range=24h");
  await page.getByRole("button", { name: "Show as table" }).first().click();
  await expect(page.getByRole("region", { name: /Gas sensor readings/ })).toBeVisible();
  // report: titled as a summary, never a certificate. Printing the SCREEN page points to the A4
  // document (the A4 document itself is tested in phase3-1-layout.spec.ts)
  await page.goto("/app/manage/reports?range=7d");
  // the page streams (loading.tsx): wait until the streamed copy has replaced the fallback, then
  // require exactly one disclaimer (a real duplicate would still fail)
  // (React reveals streamed boundaries with a short delay: for a moment the hidden streamed copy exists
  // next to the revealed one, so first wait for one VISIBLE disclaimer, then for exactly one in total)
  await expect(page.getByText(/It is not a safety certificate/).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByText(/It is not a safety certificate/)).toHaveCount(1);
  await expect(page.getByRole("heading", { name: /certificate/i })).toHaveCount(0);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".app-header")).toBeHidden();
  await expect(page.getByText(/opens the print layout/)).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByText(/opens the print layout/)).toBeHidden();
  // activity filters and keyset paging
  await page.goto("/app/manage/activity?filter=admin");
  await expect(page.getByText("Household renamed")).toBeVisible();
  await page.goto("/app/manage/activity?filter=device");
  await expect(page.getByText("Household renamed")).toHaveCount(0);
});

test("responsive: analytics and report at 12 sizes plus landscape", async ({ page }) => {
  await loginUi(page, mail("dadmin"));
  const sizes = [[320, 568], [360, 740], [375, 667], [390, 844], [412, 915], [430, 932], [600, 960], [768, 1024], [820, 1180], [1024, 768], [1280, 800], [1920, 1080], [844, 390]];
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w!, height: h! });
    for (const p of ["/app/manage/analytics?range=7d", "/app/manage/reports?range=7d", "/app/manage/device?range=7d"]) {
      await page.goto(p);
      await noOverflow(page);
      const m = await measureLayout(page);
      expect([...m.chartsOutside, ...m.cardsOutside], `${w}x${h} ${p}`).toEqual([]);
    }
  }
});

test("user-controlled names render as inert text (no HTML or script execution)", async ({ page }) => {
  await loginUi(page, mail("dadmin"));
  await page.setViewportSize({ width: 390, height: 844 });
  for (const p of ["/app/manage/activity", "/app/manage/family", "/app/manage/analytics?range=7d#notifications"]) {
    await page.goto(p);
    await expect(page.getByText(XSS_NAME).first()).toBeVisible();                 // shown literally
    expect(await page.locator('#main img[src="x"]').count(), p).toBe(0);           // never parsed as HTML
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss), p).toBeUndefined();
  }
  const csv = await (await page.request.get("/api/household/export/activity?range=7d")).text();
  expect(csv).toContain(XSS_NAME.replace(/"/g, '""'));                              // exported as plain text, quoted
});
