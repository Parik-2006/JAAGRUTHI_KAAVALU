import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, streamSettled, expectNoSidewaysScroll } from "./helpers";

/* Phase 2 household-management UI: languages, responsive widths, accessibility, keyboard and
 * dialog behaviour, invitation and transfer flows, tours. Runs after the other suites (it
 * changes the seeded household A). Demo data only. SHOTS=1 saves docs/reports/screenshots/phase-2/. */

const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 1 });
test.afterAll(async () => { await sql.end(); });
// flows.spec leaves a practice (simulated) leak active in household A; its full-screen emergency
// overlay would correctly cover these screens. End that practice run first (simulation data only).
test.beforeAll(async () => {
  const [a] = await sql`select household_id from public.household_members m join public.profiles p on p.id = m.user_id where p.email = 'admin@jk.local'`;
  await sql`update public.simulation_sessions set status = 'stopped', ended_at = now() where household_id = ${a!.household_id} and status in ('running', 'paused')`;
  await sql`update public.alert_events set status = 'resolved', resolved_at = now() where household_id = ${a!.household_id} and status = 'active' and is_simulation`;
});
// Several tests visit 9-36 pages each (3 languages x 2 sizes, or 12 viewports): allow time for that.
test.describe.configure({ timeout: 300_000 });
const SHOTS = process.env.SHOTS === "1";
const dir = path.join("docs", "reports", "screenshots", "phase-2");
async function shot(page: Page, name: string, full = false) {
  if (!SHOTS) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: full });
}
async function login(page: Page, email: string, locale = "en") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "alerts", "history", "help", "profile", "manage", "family", "device", "analytics"]) {
    await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });
  }
  await page.request.patch("/api/me", { data: { locale }, headers: { origin } });
}
async function noOverflow(page: Page) {
  await expectNoSidewaysScroll(page);
}
const MANAGE = ["/app/manage", "/app/manage/family", "/app/manage/activity"];

test("management screens in English, Kannada and Hindi: no overflow, no axe violations", async ({ page }) => {
  for (const locale of ["en", "kn", "hi"]) {
    await login(page, "admin@jk.local", locale);
    for (const [w, h, label] of [[390, 844, "mobile"], [1440, 900, "desktop"]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const p of MANAGE) {
        await page.goto(p);
        await expect(page.locator("#main h1").first()).toBeVisible();
        await noOverflow(page);
        if (w === 390) {
          const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
          expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${locale} ${p}`).toEqual([]);
        }
        if (p !== "/app/manage/activity") await shot(page, `${p.split("/").pop()}-${locale}-${label}`, w === 390);
      }
    }
  }
  await page.request.patch("/api/me", { data: { locale: "kn" }, headers: { origin: new URL(page.url()).origin } });   // seeded language
});

test("management screens at all 12 viewport sizes and with larger text", async ({ page }) => {
  await login(page, "admin@jk.local");
  for (const [w, h] of [[320, 640], [360, 780], [375, 667], [390, 844], [393, 852], [414, 896], [430, 932], [768, 1024], [1024, 768], [1440, 900], [844, 390], [667, 375]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of MANAGE) { await page.goto(p); await noOverflow(page); }
  }
  const origin = new URL(page.url()).origin;
  await page.request.patch("/api/me", { data: { largeText: true }, headers: { origin } });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/app/manage/family");
  await noOverflow(page);
  await shot(page, "family-large-text-360");
  await page.request.patch("/api/me", { data: { largeText: false, locale: "kn" }, headers: { origin } });
});

test("member actions sheet is keyboard operable and returns focus", async ({ page }) => {
  await login(page, "admin@jk.local");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/family");
  const opener = page.getByRole("button", { name: /Actions for Ravi/ });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Make administrator" })).toBeVisible();
  await shot(page, "member-actions-sheet");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("revoke an invitation, invite someone, renew the link", async ({ page }) => {
  await login(page, "admin@jk.local");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/manage/family");
  await streamSettled(page);                                                  // React 19.3 batched reveal: no hidden duplicate
  await expect(page.locator("#invite-email")).toBeDisabled();                 // all three seats taken
  await page.getByRole("button", { name: "Cancel invitation" }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shot(page, "revoke-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(page.locator("[data-seat='free']")).toHaveCount(1);
  await expect(page.locator("#invite-email")).toBeEnabled();
  const email = `asha.cousin.${Date.now()}@jk.local`;
  await page.locator("#invite-email").fill(email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Invitation created")).toBeVisible();
  await expect(page.locator("[data-seat='held']")).toHaveCount(1);
  await shot(page, "invitation-created", true);
  const first = await page.getByRole("textbox", { name: "Invitation link" }).first().inputValue();
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: email }).getByRole("button", { name: "Send a new link" }).click();
  await expect(page.getByText("New invitation link created. The previous link no longer works.").first()).toBeVisible();
  const second = await page.getByRole("textbox", { name: "Invitation link" }).inputValue();
  expect(second).not.toBe(first);
  await shot(page, "invitation-renewed", true);
  // the old link is dead, the new one previews
  expect((await page.request.get(new URL(first).pathname)).ok()).toBeTruthy();
  await page.goto(new URL(first).pathname);
  await expect(page.getByText("This invitation link is not valid.")).toBeVisible();
});

test("administrator transfer: password re-confirmation, pending banner, member's decision", async ({ page, browser }) => {
  await login(page, "admin@jk.local");
  await page.setViewportSize({ width: 390, height: 844 });
  await sql`update local_auth.sessions set reauth_at = now() - interval '1 hour'
    where user_id = (select id from public.profiles where email = 'admin@jk.local')`;
  await page.goto("/app/manage/family");
  await page.getByRole("button", { name: /Actions for Ravi/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make administrator" }).click();
  await shot(page, "transfer-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  const reauth = page.getByRole("dialog", { name: "Confirm it's you" });
  await expect(reauth).toBeVisible();
  await shot(page, "transfer-reauth");
  await reauth.locator("#reauth-password").fill(PASSWORD);
  await reauth.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText(/has been asked to become the administrator/)).toBeVisible();
  await shot(page, "transfer-pending");
  // Ravi sees the request on Home and declines it (the household keeps its administrator)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const ravi = await ctx.newPage();
  await login(ravi, "ravi@jk.local");
  await ravi.goto("/app");
  await expect(ravi.getByRole("heading", { name: "Become the household administrator?" })).toBeVisible();
  // the request sits below the safety status and emergency controls, which stay first
  const status = await ravi.locator("#status-title").boundingBox();
  const offerBox = await ravi.getByRole("heading", { name: "Become the household administrator?" }).boundingBox();
  expect(offerBox!.y).toBeGreaterThan(status!.y);
  await ravi.getByRole("heading", { name: "Become the household administrator?" }).scrollIntoViewIfNeeded();
  await shot(ravi, "transfer-offer-home");
  await ravi.getByRole("button", { name: "Decline" }).click();
  await ravi.waitForURL("**/app");
  await expect(ravi.getByRole("heading", { name: "Become the household administrator?" })).toHaveCount(0);
  await ctx.close();
  await page.goto("/app/manage/activity");
  await expect(page.getByText("Administrator change declined").first()).toBeVisible();
  await shot(page, "security-activity");
});

test("profile security section and family tour", async ({ page }) => {
  await login(page, "admin@jk.local");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/profile");
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await page.getByRole("heading", { name: "Security" }).scrollIntoViewIfNeeded();
  await shot(page, "profile-security");
  await page.request.delete("/api/me/tutorials", { headers: { origin: new URL(page.url()).origin } });
  await page.goto("/app/manage/family");
  const pop = page.locator(".driver-popover");
  await expect(pop).toBeVisible({ timeout: 15_000 });
  const b = (await pop.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(391);
  await shot(page, "family-tour");
  await page.keyboard.press("Escape");
});
