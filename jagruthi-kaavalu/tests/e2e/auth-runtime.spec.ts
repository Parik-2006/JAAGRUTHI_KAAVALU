import { expect, test, type Page } from "@playwright/test";
import { PASSWORD } from "./helpers";

/* Regression: authentication must not raise browser runtime errors, in production
 * (`npm run test:e2e`) or in development mode with a cold compile (`npm run test:e2e:dev`).
 * Phase 1.1 root cause: router.replace() + router.refresh() fired two concurrent RSC requests
 * after login; in dev the second aborted the first mid-stream, and React's Flight client threw
 * "frame.join is not a function" / "chunk.reason.enqueueModel is not a function". */

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // Resource 4xx/5xx lines carry no stack and are covered by other assertions.
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console.error: ${text}`);
  });
  return errors;
}

async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto("/auth/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.locator("form button[type='submit']").click();
}

test("login and logout cycles raise no browser runtime errors", async ({ page }) => {
  const errors = watch(page);
  for (let cycle = 0; cycle < 3; cycle++) {
    await login(page, cycle % 2 ? "admin@jk.local" : "ravi@jk.local");
    await page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 180_000 });
    await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(1500); // let streamed RSC/debug rows finish
    expect(errors, `runtime errors after login, cycle ${cycle + 1}`).toEqual([]);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    for (const tour of ["home", "alerts", "history", "help", "profile"]) {
      await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin: new URL(page.url()).origin } });
    }
    if (cycle === 0) {
      await page.reload();                                         // tours now marked seen: none auto-starts over the nav
      await page.locator("#main h1").first().waitFor({ timeout: 120_000 });
      // Every household page, reached by tapping the
      for (const p of ["/app/history", "/app/alerts", "/app/help", "/app"]) {   // bottom navigation (client-side, cold routes)
        await page.locator(`nav.bottom-nav a[href='${p}']`).click();
        await page.waitForURL((u) => u.pathname === p, { timeout: 180_000 });
        await page.locator("#main h1").first().waitFor({ timeout: 120_000 });
        await page.waitForTimeout(800);
        expect(errors, `runtime errors on ${p}`).toEqual([]);
      }
    }
    await page.goto("/app/profile");
    await page.getByRole("button", { name: /Log out|ಲಾಗ್ ಔಟ್|लॉग आउट/ }).click();
    await page.waitForURL((u) => u.pathname === "/", { timeout: 60_000 });
  }
  expect(errors).toEqual([]);
});

test("wrong password shows an inline error, keeps the user on login, and raises no runtime errors", async ({ page }) => {
  const errors = watch(page);
  await login(page, "ravi@jk.local", "wrong-password-1");
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 60_000 });
  expect(new URL(page.url()).pathname).toBe("/auth/login");
  // The password field can be revealed and hidden again.
  const toggle = page.getByRole("button", { name: /Show password/ });
  await toggle.click();
  await expect(page.locator("#password")).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: /Hide password/ }).click();
  await expect(page.locator("#password")).toHaveAttribute("type", "password");
  expect(errors.filter((e) => !/401|INVALID_CREDENTIALS/.test(e))).toEqual([]);
});

/* Task 3 workflow checks (local authentication, local mailbox). Each also asserts that no
 * browser runtime error occurred. A fresh account is used so demo passwords never change. */
async function registerViaUi(page: Page, email: string, password: string) {
  await page.goto("/auth/register?path=new");
  await page.locator("#name").fill("Phase Test");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  const submit = page.getByRole("button", { name: "Create account" });
  await submit.dblclick();                                         // repeated submission is harmless
  await page.waitForURL(/\/auth\/check-email/, { timeout: 120_000 });
}
async function mailLink(page: Page, email: string, subject: RegExp) {
  await page.goto("/dev/mailbox");
  return page.locator("article", { hasText: email }).filter({ hasText: subject }).first().getByRole("link").getAttribute("href");
}

test("register, verify, forgot and reset password, then log in with the new password", async ({ page }) => {
  const errors = watch(page);
  const email = `phase11.${Date.now()}@jk.local`;
  await registerViaUi(page, email, "firstpass1");
  await expect(page.getByText(/local mailbox/i).first()).toBeVisible();   // local mode never claims an internet email
  const verify = await mailLink(page, email, /Verify your/);
  await page.goto(verify!);
  await expect(page.getByText("Your email is verified.")).toBeVisible({ timeout: 60_000 });
  await page.waitForURL(/\/onboarding/, { timeout: 60_000 });
  await page.request.post("/api/auth/logout", { data: {}, headers: { origin: new URL(page.url()).origin } });

  await page.goto("/auth/forgot");
  await page.locator("#email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  const reset = await mailLink(page, email, /Reset your/);
  await page.goto(reset!);
  await page.locator("#password").fill("secondpass2");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/auth\/login\?reset=1/, { timeout: 60_000 });
  await expect(page.getByText("Password updated. Please log in.")).toBeVisible();

  await login(page, email, "firstpass1");                          // the old password no longer works
  await expect(page.getByRole("alert")).toBeVisible();
  await login(page, email, "secondpass2");
  await page.waitForURL(/\/onboarding/, { timeout: 120_000 });
  expect(errors.filter((e) => !/401|INVALID_CREDENTIALS/.test(e))).toEqual([]);
});

test("invalid verification link and duplicate registration are handled safely", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/auth/verify?token=not-a-real-token-0000000000");
  await expect(page.getByText("This link is invalid or has expired.")).toBeVisible({ timeout: 60_000 });
  // Registering an existing email shows the same screen as a new account (no account enumeration);
  // the real owner is told about the attempt instead.
  await registerViaUi(page, "ravi@jk.local", "anotherpass3");
  await page.goto("/dev/mailbox");
  const notice = page.locator("article", { hasText: "ravi@jk.local" }).filter({ hasText: /sign-in attempt/ }).first();
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link")).toHaveCount(0);           // the notice carries no sign-in or verify link
  await login(page, "ravi@jk.local");                              // the existing account is untouched
  await page.waitForURL(/\/app/, { timeout: 120_000 });
  expect(errors.filter((e) => !/400|401|INVALID/.test(e))).toEqual([]);
});

test("session persists across reloads; login honours a safe ?next= target", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/app/help");
  await page.waitForURL(/\/auth\/login/);                          // protected page while signed out
  await page.goto("/auth/login?next=%2Fapp%2Fhelp");
  await page.locator("#email").fill("ravi@jk.local");
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type='submit']").click();
  await page.waitForURL(/\/app\/help$/, { timeout: 120_000 });
  await page.reload();
  await expect(page).toHaveURL(/\/app\/help$/);
  await page.goto("/auth/login?next=%2F%2Fevil.example");          // off-site targets are ignored
  await page.locator("#email").fill("ravi@jk.local");
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type='submit']").click();
  await page.waitForURL((u) => u.origin === new URL(page.url()).origin && u.pathname.startsWith("/app"), { timeout: 120_000 });
  expect(errors).toEqual([]);
});
