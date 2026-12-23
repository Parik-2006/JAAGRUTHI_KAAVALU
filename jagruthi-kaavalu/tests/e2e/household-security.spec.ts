import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { expect, test, type APIRequestContext, type PlaywrightWorkerArgs } from "@playwright/test";
import { hashPassword } from "../../src/lib/server/crypto";
import { PASSWORD } from "./helpers";

/* Phase 2 cross-household security over HTTP: real session cookies, real device bearer
 * tokens, real route handlers, database functions and RLS (server role: `authenticated`).
 * Household A is the seeded "Rao family" (admin@jk.local, ravi@jk.local, meena@jk.local);
 * Household B and the extra identities are created here in the isolated jk_e2e database.
 * Concurrency (final seat, transfers, pairing), orphan-free creation and restricted-role
 * checks are covered at the database level in tests/integration/phase2-household.test.ts. */

const sql = postgres(process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jk_e2e", { onnotice: () => {}, max: 2 });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tok = () => randomBytes(32).toString("base64url");
const tag = Date.now().toString(36);
const mail = (n: string) => `${n}.${tag}@sec.test`;

const fx = {} as Record<"hidA" | "hidB" | "hidC" | "adminB" | "b1" | "b2" | "nohome" | "nina" | "other" | "devA" | "bearerA" | "devB" | "bearerB"
  | "alertB" | "cmdA" | "tokB" | "tokExpired" | "tokRevoked" | "invB", string>;

async function makeUser(email: string) {
  const [u] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${email}, now(), ${sql.json({ full_name: email.split(".")[0] })}) returning id`;
  await sql`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PASSWORD)})`;
  return u!.id as string;
}
async function physical(hid: string | null) {
  const secret = tok();
  const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at) values (${"JK-S" + randomBytes(4).toString("hex").toUpperCase()}, 'physical', ${hid}, ${hid ? "active" : "unpaired"}, now()) returning id`;
  await sql`insert into public.device_credentials (device_id, secret_hash) values (${d!.id}, ${sha(secret)})`;
  await sql`insert into public.device_status (device_id, household_id) values (${d!.id}, ${hid})`;
  return { id: d!.id as string, bearer: `Bearer ${d!.id}.${secret}` };
}

test.beforeAll(async () => {
  const [a] = await sql`select h.id from public.households h join public.household_members m on m.household_id = h.id
    join public.profiles p on p.id = m.user_id where p.email = 'admin@jk.local'`;
  fx.hidA = a!.id;
  fx.adminB = await makeUser(mail("adminb")); fx.b1 = await makeUser(mail("b1")); fx.b2 = await makeUser(mail("b2"));
  fx.nohome = await makeUser(mail("nohome")); fx.nina = await makeUser(mail("nina")); fx.other = await makeUser(mail("other"));
  const [b] = await sql`insert into public.households (name, created_by) values ('Household B private', ${fx.adminB}) returning id`;
  fx.hidB = b!.id;
  await sql`insert into public.household_members (household_id, user_id, role) values (${fx.hidB}, ${fx.adminB}, 'admin'), (${fx.hidB}, ${fx.b1}, 'member'), (${fx.hidB}, ${fx.b2}, 'member')`;
  // "Device A" lives in its own fixture household: household A may already have its one
  // active physical device (flows.spec pairs the seeded ESP32), and that limit is enforced.
  const cAdmin = await makeUser(mail("cadmin"));
  const [c] = await sql`insert into public.households (name, created_by) values ('Household C', ${cAdmin}) returning id`;
  await sql`insert into public.household_members (household_id, user_id, role) values (${c!.id}, ${cAdmin}, 'admin')`;
  fx.hidC = c!.id;
  const devA = await physical(fx.hidC); const devB = await physical(fx.hidB);
  Object.assign(fx, { devA: devA.id, bearerA: devA.bearer, devB: devB.id, bearerB: devB.bearer });
  const [al] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${fx.hidB}, ${fx.devB}, 'POSSIBLE_LEAK', 'critical', false) returning id`;
  fx.alertB = al!.id;
  const [cmd] = await sql`insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, expires_at, status, nonce)
    values (${fx.hidC}, ${fx.devA}, false, ${"sec-" + tag}, now() + interval '10 minutes', 'REQUESTED', ${tok()}) returning id`;
  fx.cmdA = cmd!.id;
  await sql`update public.device_commands set status = 'AUTHORIZED' where id = ${fx.cmdA}`;
  await sql`update public.device_commands set status = 'QUEUED' where id = ${fx.cmdA}`;
  await sql`update public.device_commands set status = 'DELIVERED' where id = ${fx.cmdA}`;
  // invitations: B pending (for nina), A expired, A revoked
  fx.tokB = tok(); fx.tokExpired = tok(); fx.tokRevoked = tok();
  const [ib] = await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
    values (${fx.hidB}, ${mail("nina")}, ${sha(fx.tokB)}, ${fx.adminB}, now() + interval '1 day') returning id`;
  fx.invB = ib!.id;
  await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
    values (${fx.hidA}, ${mail("nohome")}, ${sha(fx.tokExpired)}, (select user_id from public.household_members where household_id = ${fx.hidA} and role = 'admin'), now() - interval '1 hour')`;
  await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at, status, revoked_at)
    values (${fx.hidA}, ${"rev." + mail("nohome")}, ${sha(fx.tokRevoked)}, (select user_id from public.household_members where household_id = ${fx.hidA} and role = 'admin'), now() + interval '1 day', 'revoked', now())`;
});
test.afterAll(async () => { await sql.end(); });

async function as(pw: PlaywrightWorkerArgs["playwright"], baseURL: string, email: string | null): Promise<APIRequestContext> {
  const ctx = await pw.request.newContext({ baseURL, extraHTTPHeaders: { origin: new URL(baseURL).origin } });
  if (email) expect((await ctx.post("/api/auth/login", { data: { email, password: PASSWORD } })).ok(), `login ${email}`).toBeTruthy();
  return ctx;
}
const code = async (r: { json: () => Promise<unknown> }) => ((await r.json()) as { error?: { code: string } }).error?.code;

test("administrator A cannot read, change or remove anything in household B by changing ids", async ({ playwright, baseURL }) => {
  const a = await as(playwright, baseURL!, "admin@jk.local");
  const status = await (await a.get("/api/household/status")).json() as { data: { householdName: string } };
  expect(status.data.householdName).not.toBe("Household B private");
  expect((await a.post(`/api/alerts/${fx.alertB}/ack`, { data: {} })).status()).toBe(403);
  expect((await a.patch(`/api/household/devices/${fx.devB}`, { data: { name: "taken" } })).status()).toBe(403);
  expect((await a.delete(`/api/household/devices/${fx.devB}`)).status()).toBe(403);
  const rm = await a.delete(`/api/household/members/${fx.b1}`);
  expect([403, 404]).toContain(rm.status());
  expect((await a.delete(`/api/household/invitations/${fx.invB}`)).status()).toBe(403);
  expect((await a.post(`/api/household/invitations/${fx.invB}/regenerate`, { data: {} })).status()).toBe(403);
  // mass assignment: an extra householdId is refused, never applied
  expect((await a.patch("/api/household", { data: { name: "Hijacked", householdId: fx.hidB } })).status()).toBe(422);
  const [b] = await sql`select name from public.households where id = ${fx.hidB}`;
  expect(b!.name).toBe("Household B private");
  expect((await sql`select count(*)::int n from public.household_members where household_id = ${fx.hidB}`)[0]!.n).toBe(3);
  expect((await sql`select status from public.household_invitations where id = ${fx.invB}`)[0]!.status).toBe("pending");
  expect((await sql`select name from public.devices where id = ${fx.devB}`)[0]!.name).not.toBe("taken");
  // the refused attempts are recorded in A's own audit log, not B's
  const rej = await sql`select action from public.audit_logs where household_id = ${fx.hidA} and outcome = 'rejected' and action in ('member.remove', 'invitation.revoke')`;
  expect(rej.length).toBeGreaterThanOrEqual(2);
  expect((await sql`select count(*)::int n from public.audit_logs where household_id = ${fx.hidB} and outcome = 'rejected'`)[0]!.n).toBe(0);
  await a.dispose();
});

test("member A1 cannot use administrator, promotion or system functions", async ({ playwright, baseURL }) => {
  const m = await as(playwright, baseURL!, "ravi@jk.local");
  const [ravi] = await sql`select id from public.profiles where email = 'ravi@jk.local'`;
  const [meena] = await sql`select id from public.profiles where email = 'meena@jk.local'`;
  const forbidden: [string, () => Promise<{ status: () => number }>][] = [
    ["invite", () => m.post("/api/household/invitations", { data: { email: mail("x") } })],
    ["remove", () => m.delete(`/api/household/members/${meena!.id}`)],
    ["promote self", () => m.post(`/api/household/members/${ravi!.id}/transfer`, { data: {} })],
    ["seat", () => m.post("/api/household/seat", { data: { occupies: true } })],
    ["rename", () => m.patch("/api/household", { data: { name: "Mine" } })],
    ["consent", () => m.post("/api/household/consent", { data: { consent: false } })],
    ["analytics", () => m.get("/api/household/analytics?range=today")],
    ["system devices", () => m.get("/api/system/devices")],
    ["system telemetry", () => m.get(`/api/system/telemetry?deviceId=${fx.devA}`)],
  ];
  for (const [name, call] of forbidden) expect((await call()).status(), name).toBe(403);
  expect((await m.patch("/api/me", { data: { systemRole: "system_admin" } })).status()).toBe(422);   // client-supplied role ignored
  expect((await sql`select system_role from public.profiles where id = ${ravi!.id}`)[0]!.system_role).toBe("user");
  expect((await sql`select role from public.household_members where user_id = ${ravi!.id}`)[0]!.role).toBe("member");
  await m.dispose();
});

test("unauthenticated visitors, households-less users and device/human identity mix-ups are refused", async ({ playwright, baseURL }) => {
  const anon = await as(playwright, baseURL!, null);
  for (const p of ["/api/household/status", "/api/household/alerts", "/api/auth/sessions"]) expect((await anon.get(p)).status(), p).toBe(401);
  expect((await anon.post("/api/household/invitations", { data: { email: mail("y") } })).status()).toBe(401);
  // a device token is not a human session, and a human session is not a device token
  expect((await anon.get("/api/household/status", { headers: { authorization: fx.bearerA } })).status()).toBe(401);
  const human = await as(playwright, baseURL!, "admin@jk.local");
  expect((await human.get("/api/device/commands")).status()).toBe(401);
  const lonely = await as(playwright, baseURL!, mail("nohome"));
  expect((await lonely.get("/api/household/status")).status()).toBe(404);
  expect((await lonely.post("/api/household/invitations", { data: { email: mail("z") } })).status()).toBe(404);
  // malformed ids never produce a server error
  expect((await human.post("/api/alerts/not-a-uuid/ack", { data: {} })).status()).toBe(404);
  await anon.dispose(); await human.dispose(); await lonely.dispose();
});

test("a device cannot see or acknowledge another device's commands", async ({ playwright, baseURL }) => {
  const devB = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: fx.bearerB } });
  const list = await (await devB.get("/api/device/commands")).json() as { data: { commands: { id: string }[] } };
  expect(list.data.commands.map((c) => c.id)).not.toContain(fx.cmdA);
  const [cmd] = await sql`select nonce from public.device_commands where id = ${fx.cmdA}`;
  const ack = await devB.post("/api/device/commands/ack", { data: { command_id: fx.cmdA, nonce: cmd!.nonce, result: "executed", relay_state: true, valve_mode: "simulated" } });
  expect(((await ack.json()) as { data: { accepted: boolean } }).data.accepted).toBe(false);
  expect((await sql`select status from public.device_commands where id = ${fx.cmdA}`)[0]!.status).toBe("DELIVERED");
  await devB.dispose();
});

test("invitations: expired, revoked, replayed and wrong-recipient acceptance all fail", async ({ playwright, baseURL }) => {
  const lonely = await as(playwright, baseURL!, mail("nohome"));
  expect(await code(await lonely.post("/api/invitations/accept", { data: { token: fx.tokExpired } }))).toBe("INVITATION_EXPIRED");
  expect(await code(await lonely.post("/api/invitations/accept", { data: { token: fx.tokRevoked } }))).toBe("INVITATION_NOT_PENDING");
  expect(await code(await lonely.post("/api/invitations/accept", { data: { token: fx.tokB } }))).toBe("INVITATION_EMAIL_MISMATCH");
  const nina = await as(playwright, baseURL!, mail("nina"));
  expect((await nina.post("/api/invitations/accept", { data: { token: fx.tokB } })).ok()).toBeTruthy();
  expect(await code(await nina.post("/api/invitations/accept", { data: { token: fx.tokB } }))).toBe("INVITATION_NOT_PENDING");
  const other = await as(playwright, baseURL!, mail("other"));
  expect(await code(await other.post("/api/invitations/accept", { data: { token: fx.tokB } }))).toBe("INVITATION_NOT_PENDING");
  // the invitation page is never cached and never leaks its token through the Referer header
  const page = await other.get(`/invite/${fx.tokB}`);
  expect(page.headers()["referrer-policy"]).toBe("no-referrer");
  expect(page.headers()["cache-control"]).toContain("no-store");
  await lonely.dispose(); await nina.dispose(); await other.dispose();
});

test("a removed member loses access on their existing session immediately", async ({ playwright, baseURL }) => {
  const b2 = await as(playwright, baseURL!, mail("b2"));
  expect((await b2.get("/api/household/status")).ok()).toBeTruthy();
  const adminB = await as(playwright, baseURL!, mail("adminb"));
  expect((await adminB.delete(`/api/household/members/${fx.b2}`)).ok()).toBeTruthy();
  expect((await b2.get("/api/household/status")).status()).toBe(404);
  expect((await b2.get("/api/household/alerts")).status()).toBe(404);
  expect((await b2.post(`/api/alerts/${fx.alertB}/ack`, { data: {} })).status()).toBe(404);
  const [acc] = await sql`select count(*)::int n from auth.users where id = ${fx.b2}`;
  expect(acc!.n).toBe(1);                                                    // the account itself is kept
  await b2.dispose(); await adminB.dispose();
});

test("changing the password signs out other sessions; account switching never shows the previous household", async ({ playwright, baseURL }) => {
  const one = await as(playwright, baseURL!, mail("other"));
  const two = await as(playwright, baseURL!, mail("other"));
  expect(((await (await two.get("/api/auth/sessions")).json()) as { data: { others: number } }).data.others).toBeGreaterThanOrEqual(1);
  expect((await one.post("/api/auth/password", { data: { current: PASSWORD, next: "brandnew42" } })).ok()).toBeTruthy();
  expect((await two.get("/api/auth/sessions")).status()).toBe(401);                    // signed out
  expect((await one.get("/api/auth/sessions")).ok()).toBeTruthy();                       // this one kept
  // same browser context: user of household A, then user of household B
  const shared = await as(playwright, baseURL!, "ravi@jk.local");
  const first = await shared.get("/api/household/status");
  expect(first.headers()["cache-control"]).toContain("no-store");
  await shared.post("/api/auth/logout", { data: {} });
  expect((await shared.get("/api/household/status")).status()).toBe(401);
  expect((await shared.post("/api/auth/login", { data: { email: mail("adminb"), password: PASSWORD } })).ok()).toBeTruthy();
  const second = await (await shared.get("/api/household/status")).json() as { data: { householdName: string } };
  expect(second.data.householdName).toBe("Household B private");
  await one.dispose(); await two.dispose(); await shared.dispose();
});

test("administrator transfer needs a fresh password, the member's acceptance, and leaves exactly one administrator", async ({ playwright, baseURL }) => {
  const adminB = await as(playwright, baseURL!, mail("adminb"));
  // Signing in counts as fresh authentication; age it to prove the check is enforced.
  await sql`update local_auth.sessions set reauth_at = now() - interval '1 hour' where user_id = ${fx.adminB}`;
  expect(await code(await adminB.post(`/api/household/members/${fx.b1}/transfer`, { data: {} }))).toBe("REAUTH_REQUIRED");
  expect(await code(await adminB.post("/api/auth/reauth", { data: { password: "wrong-password1" } }))).toBe("INVALID_CREDENTIALS");
  expect((await adminB.post("/api/auth/reauth", { data: { password: PASSWORD } })).ok()).toBeTruthy();
  const started = await (await adminB.post(`/api/household/members/${fx.b1}/transfer`, { data: {} })).json() as { data: { transferId: string } };
  const id = started.data.transferId;
  expect((await sql`select role from public.household_members where user_id = ${fx.adminB}`)[0]!.role).toBe("admin");   // unchanged until accepted
  const stranger = await as(playwright, baseURL!, "meena@jk.local");
  expect((await stranger.post(`/api/household/transfers/${id}`, { data: { accept: true } })).status()).toBe(403);
  const b1 = await as(playwright, baseURL!, mail("b1"));
  expect((await b1.post(`/api/household/transfers/${id}`, { data: { accept: true } })).ok()).toBeTruthy();
  const roles = await sql`select user_id, role from public.household_members where household_id = ${fx.hidB} order by role`;
  expect(roles.filter((r) => r.role === "admin").map((r) => r.user_id)).toEqual([fx.b1]);
  // the former administrator's existing session immediately lost management rights
  expect((await adminB.post("/api/household/seat", { data: { occupies: false } })).status()).toBe(403);
  await adminB.dispose(); await stranger.dispose(); await b1.dispose();
});
