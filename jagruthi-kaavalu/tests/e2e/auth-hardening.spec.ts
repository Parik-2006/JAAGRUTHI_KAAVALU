import { expect, test, type APIRequestContext } from "@playwright/test";
import { PASSWORD, login } from "./helpers";

/* Phase 2 authentication hardening. Each test was written to FAIL on the Phase 1.1 code,
 * confirming the weakness, and passes after the fix (see the Phase 2 report, §2):
 *   1. open redirect through a backslash in ?next=
 *   2. a session cookie kept working after logout (stateless sessions)
 *   3. login rate limit keyed on a client-controlled X-Forwarded-For header
 *   4. account enumeration through ACCOUNT_LOCKED (only existing accounts lock) */

const origin = (base: string) => ({ origin: new URL(base).origin });

async function apiLogin(request: APIRequestContext, base: string, email: string, password = PASSWORD) {
  return request.post("/api/auth/login", { data: { email, password }, headers: origin(base) });
}

test("login never redirects off-site, including backslash and encoded variants", async ({ page, baseURL }) => {
  for (const next of ["/\\evil.example", "/%5Cevil.example", "//evil.example", "https://evil.example", "/\t/evil.example"]) {
    await page.goto(`/auth/login?next=${encodeURIComponent(next)}`);
    await page.locator("#email").fill("ravi@jk.local");
    await page.locator("#password").fill(PASSWORD);
    await page.locator("form button[type='submit']").click();
    await page.waitForLoadState("load");
    await page.waitForTimeout(1500);
    expect(new URL(page.url()).origin, `redirected off-site for next=${next}`).toBe(new URL(baseURL!).origin);
    await page.request.post("/api/auth/logout", { data: {}, headers: origin(baseURL!) });
  }
});

test("a session cookie stops working after logout (server-side revocation)", async ({ playwright, baseURL }) => {
  const a = await playwright.request.newContext({ baseURL });
  expect((await apiLogin(a, baseURL!, "ravi@jk.local")).ok()).toBeTruthy();
  const { cookies } = await a.storageState();
  const session = cookies.find((c) => c.name === "jk_session")!;
  expect((await a.get("/api/household/status")).ok()).toBeTruthy();
  await a.post("/api/auth/logout", { data: {}, headers: origin(baseURL!) });
  // Replay the captured cookie from a different client.
  const b = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie: `jk_session=${session.value}` } });
  expect((await b.get("/api/household/status")).status()).toBe(401);
  // Phase 5.1 known-device cookie: HttpOnly, only sent to /api/auth, grants no access by itself
  const device = cookies.find((c) => c.name === "jk_known_device")!;
  expect(device.httpOnly).toBe(true);
  expect(device.path).toBe("/api/auth");
  expect(device.value).not.toContain("@");
  const c = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie: `jk_known_device=${device.value}` } });
  expect((await c.get("/api/household/status")).status()).toBe(401);
  await a.dispose(); await b.dispose(); await c.dispose();
});

test("rotating X-Forwarded-For does not bypass the per-account login limit", async ({ playwright, baseURL }) => {
  const ctx = await playwright.request.newContext({ baseURL });
  const email = `nobody.${Date.now()}@jk.local`;
  const codes: number[] = [];
  for (let i = 0; i < 14; i++) {
    const r = await ctx.post("/api/auth/login", { data: { email, password: "wrongpass1" }, headers: { ...origin(baseURL!), "x-forwarded-for": `203.0.113.${i}` } });
    codes.push(r.status());
  }
  expect(codes.slice(-1)[0], `statuses: ${codes.join(",")}`).toBe(429);
  await ctx.dispose();
});

test("failed logins look the same for existing and non-existing accounts", async ({ playwright, baseURL }) => {
  const ctx = await playwright.request.newContext({ baseURL });
  const seen = async (email: string) => {
    const out: string[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await ctx.post("/api/auth/login", { data: { email, password: "wrongpass1" }, headers: origin(baseURL!) });
      out.push(`${r.status()}:${((await r.json()) as { error?: { code: string } }).error?.code}`);
    }
    return out;
  };
  const real = await seen("meena@jk.local");
  const fake = await seen(`ghost.${Date.now()}@jk.local`);
  expect(real).toEqual(fake);
  await ctx.dispose();
});

test("security headers include a same-origin Content-Security-Policy (Phase 5.1)", async ({ request }) => {
  for (const path of ["/", "/auth/login", "/offline"]) {
    const res = await request.get(path);
    const csp = res.headers()["content-security-policy"] ?? "";
    for (const d of ["default-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "connect-src 'self'"])
      expect(csp, `${path}: ${d}`).toContain(d);
    expect(csp, `${path}: no eval in production`).not.toContain("unsafe-eval");
    expect(res.headers()["x-frame-options"]).toBe("DENY");
  }
});

test("the Content-Security-Policy blocks nothing the app itself uses (household and system pages, Phase 5.1)", async ({ page }) => {
  const violations: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __csp: string[] }).__csp = [...((window as unknown as { __csp?: string[] }).__csp ?? []), `${e.violatedDirective} ${e.blockedURI}`];
    });
  });
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()); });
  const visit = async (paths: string[]) => {
    for (const p of paths) {
      await page.goto(p);
      await page.waitForLoadState("networkidle");
      violations.push(...(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).map((v) => `${p}: ${v}`));
    }
  };
  await visit(["/", "/auth/login", "/offline"]);
  await login(page, "ravi@jk.local");
  await visit(["/app", "/app/alerts", "/app/history", "/app/practice", "/app/help", "/app/profile"]);
  await page.context().clearCookies();
  await login(page, "admin@jk.local");
  await visit(["/app/manage", "/app/manage/analytics", "/print/household-report?range=7d"]);
  expect(violations).toEqual([]);
});
