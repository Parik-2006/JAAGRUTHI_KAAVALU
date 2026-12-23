import { expect, test } from "@playwright/test";
import { login, noHorizontalOverflow, seedInfo, skipTours } from "./helpers";

const ALL_TOURS = ["home", "alerts", "history", "help", "profile", "manage", "family", "device", "analytics",
  "sys_overview", "sys_devices", "sys_telemetry", "sys_analysis", "sys_events", "sys_lab", "sys_simulation", "sys_aiml", "sys_security"];

test("welcome page works in all three languages before login", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("img", { name: /ಜಾಗೃತಿ ಕಾವಲು/ })).toBeVisible();   // the logo carries both names
  await page.getByRole("radio", { name: "ಕನ್ನಡ" }).click();
  await expect(page.getByRole("link", { name: "ಪ್ರಾರಂಭಿಸಿ" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "kn");
  await noHorizontalOverflow(page);
  await page.getByRole("radio", { name: "हिन्दी" }).click();
  await expect(page.getByRole("link", { name: "शुरू करें" })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole("radio", { name: "English" }).click();
  await expect(page.getByRole("link", { name: "Get started" })).toBeVisible();
});

test("new household: register, verify by local mailbox, create household, virtual device, invite", async ({ page }) => {
  const email = `e2e.${Date.now()}@jk.local`;
  await page.goto("/auth/register");
  await page.getByRole("link", { name: /Register a new household/ }).click();
  await page.locator("#name").fill("Kavya Test");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/at least 8 characters/i).last()).toBeVisible();
  await page.locator("#password").fill("goodpass9");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/check-email/);

  await page.goto("/dev/mailbox");
  const link = page.locator("article", { hasText: email }).getByRole("link").first();
  await link.click();
  await expect(page.getByText("Your email is verified.")).toBeVisible();
  await page.waitForURL(/onboarding/);

  await page.locator("#name").fill("Kavya home, Basavanagudi");
  await page.getByRole("button", { name: "Create household" }).click();
  await page.getByRole("button", { name: "Use a virtual device" }).click();
  await page.locator("#invite-email").fill(`family.${Date.now()}@jk.local`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Invitation created")).toBeVisible();
  await expect(page.locator("input[readonly]")).toHaveValue(/\/invite\//);
  await page.getByRole("button", { name: "Go to my home" }).click();
  await page.waitForURL(/\/app$/);
  // first visit: the home tour starts on its own
  await expect(page.locator(".driver-popover")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Monitoring unavailable" })).toBeVisible();   // idle virtual device is never "fine"
  await expect(page.getByText("Virtual device: practice only")).toBeVisible();
});

test("practice emergency: warning overlay, shut-off request, simulated execution", async ({ page }) => {
  await login(page, "admin@jk.local");          // Kannada profile
  await skipTours(page, ALL_TOURS);
  await page.request.patch("/api/me", { data: { locale: "en" }, headers: { origin: "http://localhost:3100" } });
  await page.goto("/app/practice");
  await page.getByRole("listitem").filter({ hasText: "Spot a simulated warning" }).getByRole("button").click();
  const overlay = page.getByRole("alertdialog");
  await expect(overlay).toBeVisible({ timeout: 40_000 });
  await expect(overlay.getByText("Practice", { exact: true })).toBeVisible();   // Phase 5 provenance label (was "Simulation")
  await expect(overlay.getByRole("button", { name: /no/i })).toHaveCount(0);   // no button that bypasses protection
  await overlay.getByRole("button", { name: "YES, SHUT OFF GAS" }).click();
  await expect(overlay.getByText(/Simulation: virtual valve closed|Shut-off requested/).first()).toBeVisible({ timeout: 20_000 });
  await expect(overlay.getByText("Simulation: virtual valve closed.")).toBeVisible({ timeout: 30_000 });
  await overlay.getByRole("button", { name: "I have seen this" }).click();
  await expect(overlay.getByRole("button", { name: "Seen by you" })).toHaveAttribute("aria-pressed", "true");   // Phase 5: state shown, not resolved
  await overlay.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Practice: possible gas leak", exact: true })).toBeVisible();   // sticky banner remains (Phase 5 practice wording)
  await page.goto("/app/history");
  await expect(page.getByText(/Shut-off: Command executed/).first()).toBeVisible();
});

test("family member: no management area; alerts and help in Hindi fit on a phone", async ({ page }) => {
  await login(page, "meena@jk.local");
  await skipTours(page, ALL_TOURS);
  await page.goto("/app/manage");
  await expect(page).toHaveURL(/\/app$/);
  await page.goto("/app/help");
  await expect(page.getByRole("heading", { name: "अगर गैस रिसाव का शक हो" })).toBeVisible();
  await expect(page.getByRole("link", { name: /1906/ }).first()).toHaveAttribute("href", "tel:1906");
  await noHorizontalOverflow(page);
  await page.goto("/app");
  await noHorizontalOverflow(page);
  await page.goto("/system");
  await expect(page).toHaveURL(/\/app/);
});

test("household admin: all 3 family seats taken (2 members + 1 pending invitation) blocks another invite", async ({ page }) => {
  await login(page, "admin@jk.local");
  await skipTours(page, ALL_TOURS);
  await page.goto("/app/manage/family");
  // Phase 2 seat model: the administrator manages without a seat; members and pending invitations hold seats.
  await expect(page.locator("[data-seat='used']")).toHaveCount(2);
  await expect(page.locator("[data-seat='held']")).toHaveCount(1);
  await expect(page.locator("[data-seat='free']")).toHaveCount(0);
  await expect(page.locator("#invite-email")).toBeDisabled();
  await noHorizontalOverflow(page);
});

test("engineer console: pages render, lab simulation runs, household data hidden", async ({ page }) => {
  await login(page, "engineer@jk.local");
  await skipTours(page, ALL_TOURS);
  await expect(page).toHaveURL(/\/system/);
  for (const p of ["", "/devices", "/telemetry", "/analysis", "/events", "/lab", "/aiml", "/security"]) {
    const r = await page.goto(`/system${p}`);
    expect(r?.status(), p).toBe(200);
  }
  await page.goto("/system/devices");
  await expect(page.getByText("JK-ESP32DEMO")).toBeVisible();
  await expect(page.getByText(/Rao family/)).toHaveCount(0);
  await page.goto("/system/simulation");
  await page.getByLabel("Scenario").selectOption("both_increase");
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByText("Experimental warning raised").first()).toBeVisible({ timeout: 40_000 });
});

test("device API over HTTP: auth, pairing, batch ingestion, commands", async ({ page, request }) => {
  const s = seedInfo();
  const auth = { authorization: `Bearer ${s.physId}.${s.secret}` };
  const bad = await request.post("/api/device/telemetry", { headers: { authorization: `Bearer ${s.physId}.wrongwrongwrongwrongwrong` }, data: {} });
  expect(bad.status()).toBe(422);   // schema checked first; unauthenticated garbage never reaches the DB
  const body = (seqs: number[]) => ({
    boot_id: "e2eboot", firmware_version: "1.1.0", uptime_ms: 60_000, sample_interval_ms: 2500, warming_up: false, local_warning: false, software_simulation: false,
    baselines: { mq6: 239, mq2: 775 }, thresholds: { mq6: 339, mq2: 1007 }, valve: { reported: "closed", mode: "simulated" },
    readings: seqs.map((q) => ({ seq: q, uptime_ms: 60_000 - (seqs.at(-1)! - q) * 2500, mq6: 238, mq2: 770, t: 27.1, h: 44.6, ir: false, mq6_valid: true, mq2_valid: true, dht_valid: true })),
  });
  const wrongSecret = await request.post("/api/device/telemetry", { headers: { authorization: `Bearer ${s.physId}.wrongwrongwrongwrongwrong` }, data: body([1]) });
  expect(wrongSecret.status()).toBe(401);

  await login(page, "admin@jk.local");
  const pair = await page.request.post("/api/household/devices/pair", { data: { code: s.code }, headers: { origin: "http://localhost:3100" } });
  expect(pair.ok()).toBeTruthy();

  const r1 = await request.post("/api/device/telemetry", { headers: auth, data: body([1, 2, 3, 4]) });
  expect((await r1.json()).data).toMatchObject({ inserted: 4, duplicates: 0, paired: true });
  const r2 = await request.post("/api/device/telemetry", { headers: auth, data: body([4, 5]) });
  expect((await r2.json()).data).toMatchObject({ inserted: 1, duplicates: 1 });
  const cmds = await request.get("/api/device/commands", { headers: auth });
  expect((await cmds.json()).data.commands).toEqual([]);
});
