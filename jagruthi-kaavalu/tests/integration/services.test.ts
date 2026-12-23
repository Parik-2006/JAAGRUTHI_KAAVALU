import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { as, email, sha, sql, TEST_URL, APP_TEST_URL, user } from "../helpers/db";

// Point the server modules at the test database before they are imported.
// Phase 4: the server modules connect as the restricted login jk_app_test (not the superuser).
process.env.DATABASE_URL = APP_TEST_URL;
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.AUTH_MODE = "local";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => { jar.set(k, v); },
    delete: (k: string) => { jar.delete(k); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
}));

type Mods = {
  auth: typeof import("@/lib/server/auth"); session: typeof import("@/lib/server/session");
  devices: typeof import("@/lib/server/services/devices"); households: typeof import("@/lib/server/services/households");
  commands: typeof import("@/lib/server/services/commands"); sim: typeof import("@/lib/server/services/simulation");
  queries: typeof import("@/lib/server/queries"); db: typeof import("@/lib/server/db");
};
let m: Mods;
const d = TEST_URL ? describe : describe.skip;

beforeAll(async () => {
  if (!TEST_URL) return;
  m = {
    auth: await import("@/lib/server/auth"), session: await import("@/lib/server/session"),
    devices: await import("@/lib/server/services/devices"), households: await import("@/lib/server/services/households"),
    commands: await import("@/lib/server/services/commands"), sim: await import("@/lib/server/services/simulation"),
    queries: await import("@/lib/server/queries"), db: await import("@/lib/server/db"),
  };
});
afterAll(async () => { if (sql) await sql.end(); if (m) await m.db.db().end(); });

async function signIn(uid: string) {
  jar.clear();
  await m.auth.createSession(uid);       // real server-side session (Phase 2)
  const u = await m.auth.getCurrentUser();
  return u!;
}

async function adminWithHousehold() {
  const uid = await user(email("svc-admin"));
  await as(uid, (tx) => tx`select public.create_household('Service Home')`);
  return signIn(uid);
}

const deviceReq = (id: string, secret: string) => new NextRequest("http://localhost/api/device/telemetry", { headers: { authorization: `Bearer ${id}.${secret}` } });

function telemetry(seqs: number[], opts: { warning?: boolean; mq6?: number } = {}) {
  return {
    boot_id: "boot1", firmware_version: "1.0.0", uptime_ms: 100_000, sample_interval_ms: 2500, warming_up: false,
    local_warning: !!opts.warning, software_simulation: false,
    baselines: { mq6: 239, mq2: 775 }, thresholds: { mq6: 339, mq2: 1007 }, valve: { reported: "open" as const, mode: "simulated" as const },
    readings: seqs.map((s) => ({ seq: s, uptime_ms: 100_000 - (seqs.at(-1)! - s) * 2500, mq6: opts.mq6 ?? 240, mq2: 776, t: 27.1, h: 44.6, ir: false,
      mq6_valid: true, mq2_valid: true, dht_valid: true })),
  };
}

d("live hardware dashboard: USB bridge telemetry to the household snapshot", () => {
  it("stores the firmware diagnostics and returns only the physical device's readings", async () => {
    const { parseLine, telemetryBody } = await import("../../scripts/bridge/protocol");
    const live = await import("@/lib/server/live");
    const eng = await user(email("svc-live-eng"));
    const prov = await m.devices.provisionDevice(eng, "Kitchen");
    const admin = await adminWithHousehold();
    expect((await live.liveSnapshot(admin as never, null)).device).toBeNull();
    await m.households.pairDevice(admin, admin.membership!.householdId, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    const line = (seq: number, extra: string) => parseLine(`@JK {"v":1,"fw":"jk-usb-1.0.0","boot":"ab12cd34","seq":${seq},"up":${seq * 2500},"int":2500,` +
      `"mq6":310,"mq2":720,"b6":300,"b2":700,"t6":400,"t2":910,"t":27.5,"h":58.0,"dht":true,"ir":true,"g":true,"r":false,"bl":"blinking","bz":false,` +
      `"hc":${extra},"hr":3,"cal":"ready","sim":false,"warn":false,"st":"BELOW_TEST_THRESHOLDS"}`)!;
    const now = Date.now();
    const body = telemetryBody([{ ...line(1, "0"), at: now - 2500 }, { ...line(2, "1"), at: now }]);
    expect(await m.devices.ingestTelemetry(dev, body)).toMatchObject({ inserted: 2 });
    const snap = await live.liveSnapshot(admin as never, null);
    expect(snap.device?.kind).toBe("physical");
    expect(snap.readings).toHaveLength(2);
    expect(snap.latest).toMatchObject({ blueMode: "blinking", blue: true, green: true, red: false, highCount: 1, highRequired: 3,
      baselineReady: true, mq6Threshold: 400, status: "BELOW_TEST_THRESHOLDS", firmware: "jk-usb-1.0.0", simulated: false });
    // incremental: nothing newer than the highest id already held
    const after = await live.liveSnapshot(admin as never, Math.max(...snap.readings.map((r) => r.id)));
    expect(after.readings).toHaveLength(0);
    expect(after.latest?.id).toBe(snap.latest?.id);
  });
});

d("provisional experimental anomaly detection (firmware 1.1.0 via the USB bridge)", () => {
  it("one alert per incident, labelled experimental, real over simulation, test alarms not pushed", async () => {
    const { parseLine, telemetryBody } = await import("../../scripts/bridge/protocol");
    const admin = await adminWithHousehold();
    const reg = await m.households.registerHouseholdDevice(admin as never, "Kitchen ESP32");
    const dev = await m.devices.authenticateDevice(deviceReq(reg.deviceId, reg.secret));
    let seq = 0;
    const send = async (o: { sim?: boolean; xa?: boolean; warn?: boolean; xn?: number; xs?: boolean }) => {
      seq++;
      const l = parseLine(`@JK {"v":1,"fw":"jk-usb-1.1.0","boot":"e1x2p3r4","seq":${seq},"up":${200_000 + seq * 2500},"int":2500,` +
        `"mq6":${o.xa ? 760 : 400},"mq2":1500,"b6":0,"b2":0,"t6":0,"t2":0,"t":27.4,"h":44.0,"dht":true,"ir":true,"g":true,` +
        `"r":${!!(o.sim || o.xa || o.warn)},"bl":"blinking","bz":${!!(o.sim || o.xa || o.warn)},"hc":0,"hr":3,"cal":"waiting",` +
        `"sim":${!!o.sim},"warn":${!!o.warn},"st":"X","xm":true,"xi":true,"xa":${!!o.xa},"xn":${o.xn ?? (o.xa ? 3 : 0)},"xr":3,` +
        `"x6":700,"x2":1800,"xh6":650,"xh2":1650,"xt":30.0,"xts":false,"xw":120,"xs":${!!o.xs}}`)!;
      const now = Date.now();
      return m.devices.ingestTelemetry(dev, telemetryBody([{ ...l, at: now }], now));
    };
    const leaks = () => sql`select id, status, details from public.alert_events where device_id = ${reg.deviceId} and type = 'POSSIBLE_LEAK' order by started_at, id`;

    // "1" software simulation: a device-test alert, not pushed to the household
    await send({ sim: true });
    let a = await leaks();
    expect(a).toHaveLength(1);
    expect(a[0]!.details).toMatchObject({ software_simulation: true, detection: [] });
    const [push] = await sql`select status, detail from public.notification_logs where alert_id = ${a[0]!.id} and channel = 'push'`;
    expect(push).toMatchObject({ status: "skipped", detail: "practice: not pushed" });

    // a real experimental anomaly during the simulation: the test alert is closed, a genuine one opened
    await send({ sim: true, xa: true });
    a = await leaks();
    expect(a.map((x) => x.status)).toEqual(["resolved", "active"]);
    expect(a[1]!.details).toMatchObject({ software_simulation: false, detection: ["experimental"] });
    // a genuine alert goes through normal delivery (in tests push is not configured, so only the reason differs)
    const [pushReal] = await sql`select status, detail from public.notification_logs where alert_id = ${a[1]!.id} and channel = 'push'`;
    expect(pushReal!.detail).not.toBe("practice: not pushed");
    let status = await m.queries.householdStatus(admin as never);
    expect(status.activeLeak).toMatchObject({ id: a[1]!.id, software: false, experimental: true });
    expect(status.latestAlert).toMatchObject({ id: a[1]!.id, experimental: true });
    const hist = await m.queries.timeline(admin as never, 1);
    expect(hist.find((h) => h.kind === "alert" && h.alertId === a[1]!.id)?.experimental).toBe(true);

    // the same ongoing incident: no duplicate; the calibrated rule joining it removes the experimental-only label
    await send({ xa: true });
    await send({ xa: true, warn: true });
    a = await leaks();
    expect(a.filter((x) => x.status === "active")).toHaveLength(1);
    expect((a[1]!.details as { detection: string[] }).detection.sort()).toEqual(["experimental", "relative"]);
    status = await m.queries.householdStatus(admin as never);
    expect(status.activeLeak?.experimental).toBe(false);

    // per-reading experimental state is stored for the graphs and diagnostics
    const [row] = await sql`select exp_enabled, exp_ready, exp_alarm, exp_high_count::int c, exp_high_required::int r, exp_config
      from public.sensor_readings where device_id = ${reg.deviceId} order by sequence_number desc limit 1`;
    expect(row).toMatchObject({ exp_enabled: true, exp_ready: true, exp_alarm: true, c: 3, r: 3,
      exp_config: { mq6: 700, mq2: 1800, mq6_clear: 650, mq2_clear: 1650, temp_c: 30, warmup_s: 120 } });

    // the firmware cleared it (after its recovery hysteresis): the alert is resolved
    await send({});
    expect((await leaks()).every((x) => x.status === "resolved")).toBe(true);

    // X self-test: the experimental alarm on synthetic readings is a device test (labelled, not pushed)
    await send({ xa: true, xs: true });
    a = await leaks();
    const st = a[a.length - 1]!;
    expect(st).toMatchObject({ status: "active", details: { software_simulation: true, detection: ["experimental_self_test"] } });
    const [stPush] = await sql`select detail from public.notification_logs where alert_id = ${st.id} and channel = 'push'`;
    expect(stPush!.detail).toBe("practice: not pushed");
    status = await m.queries.householdStatus(admin as never);
    expect(status.activeLeak).toMatchObject({ software: true, experimental: true });
    await send({});
  });
});

d("household administrator registers the physical ESP32 (no system console)", () => {
  it("pairs a new unit to the caller's own household only; members and second units are refused", async () => {
    const admin = await adminWithHousehold();
    const hid = admin.membership!.householdId;
    const reg = await m.households.registerHouseholdDevice(admin as never, "Kitchen ESP32");
    const dev = await m.devices.authenticateDevice(deviceReq(reg.deviceId, reg.secret));
    expect(dev).toMatchObject({ householdId: hid, kind: "physical", state: "active" });
    const [audit] = await sql`select household_id, actor_id from public.audit_logs where action = 'device.register' and target_id = ${reg.deviceId}`;
    expect(audit).toMatchObject({ household_id: hid, actor_id: admin.id });
    expect((await sql`select 1 from public.audit_logs where action = 'device.pair' and target_id = ${reg.deviceId}`).length).toBe(1);
    const [cred] = await sql`select secret_hash from public.device_credentials where device_id = ${reg.deviceId}`;
    expect(cred!.secret_hash).toBe(sha(reg.secret));   // only the digest is stored
    // registered before the bridge runs: no DEVICE_OFFLINE while the unit has its first-contact window
    await m.devices.sweepOffline();
    expect(await sql`select 1 from public.alert_events where device_id = ${reg.deviceId}`).toHaveLength(0);

    // one active physical unit per household: the refusal happens before anything is created
    const before = await sql`select count(*)::int as n from public.devices`;
    await expect(m.households.registerHouseholdDevice(admin as never, "Second")).rejects.toMatchObject({ code: "HOUSEHOLD_HAS_DEVICE" });
    expect((await sql`select count(*)::int as n from public.devices`)[0]!.n).toBe(before[0]!.n);

    // a member of the household cannot register (refusal audited); another household's admin cannot see the unit
    const e = email("svc-reg-member");
    const mid = await user(e);
    const token = "r".repeat(40);
    await as(admin.id, (tx) => tx`select public.create_invitation(${hid}, ${e}, ${sha(token)}, 72)`);
    await m.households.acceptInvitation(await signIn(mid), token);
    const member = await signIn(mid);
    await expect(m.households.managementAction(member, "device.register", "device", "new", (a) => m.households.registerHouseholdDevice(a, "X")))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await sql`select 1 from public.audit_logs where action = 'device.register' and actor_id = ${mid} and outcome = 'rejected'`).length).toBe(1);
    const other = await adminWithHousehold();
    const mine = await as(other.id, (tx) => tx`select id from public.devices where id = ${reg.deviceId}`);
    expect(mine).toHaveLength(0);
  });
});

d("session and current user", () => {
  it("loads role, membership and verification through RLS-safe helpers", async () => {
    const u = await adminWithHousehold();
    expect(u.emailVerified).toBe(true);
    expect(u.membership?.role).toBe("admin");
    expect(u.systemRole).toBe("user");
  });
  it("rejects a tampered session cookie", async () => {
    const u = await adminWithHousehold();
    const good = jar.get("jk_session")!;
    jar.set("jk_session", good.replace(/.$/, good.endsWith("x") ? "y" : "x"));
    expect(await m.auth.getCurrentUser()).toBeNull();
    expect(u.id).toBeTypeOf("string");
  });
  it("limits failed sign-ins per email identically for existing and unknown accounts (no enumeration)", async () => {
    const e = email("lock"); const ghost = email("ghost");
    await m.auth.localSignUp({ email: e, password: "abcdefg1", name: "Lock Test", locale: "en" });
    for (const who of [e, ghost]) {
      for (let i = 0; i < 10; i++) await expect(m.auth.localSignIn(who, "wrongpass1")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
      await expect(m.auth.localSignIn(who, "wrongpass1")).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
    }
    // the limit expires with its 15-minute window; no permanent lock is stored on the account
    const [c] = await sql`select locked_until from local_auth.credentials c join auth.users u on u.id = c.user_id where u.email = ${e}`;
    expect(c!.locked_until).toBeNull();
  });
  it("a browser that signed in before is not locked out by failures from elsewhere (known-device cookie)", async () => {
    const e = email("known"); const other = email("known2");
    await m.auth.localSignUp({ email: e, password: "abcdefg1", name: "Known Device", locale: "en" });
    await m.auth.localSignUp({ email: other, password: "abcdefg1", name: "Other", locale: "en" });
    jar.clear();
    await m.auth.localSignIn(e, "abcdefg1");                       // the owner's browser
    const known = jar.get("jk_known_device")!;
    expect(known).toMatch(/^[0-9a-f]{32}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(known).not.toContain("@");                              // pseudonymous: no email address
    // someone else, without the cookie, floods the account until the shared bucket blocks them
    jar.clear();
    for (let i = 0; i < 10; i++) await expect(m.auth.localSignIn(e, "wrongpass1")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(m.auth.localSignIn(e, "abcdefg1")).rejects.toMatchObject({ code: "RATE_LIMITED" });   // still limited without the cookie
    // the owner's browser still signs in, and does not receive a second cookie
    jar.clear(); jar.set("jk_known_device", known);
    await expect(m.auth.localSignIn(e, "abcdefg1")).resolves.toBeTypeOf("string");
    expect(jar.get("jk_known_device")).toBe(known);
    // the device bucket has the same limit: guessing from a known browser is limited too
    for (let i = 0; i < 10; i++) await expect(m.auth.localSignIn(e, "wrongpass1")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(m.auth.localSignIn(e, "abcdefg1")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // a forged or another account's cookie is ignored (falls back to the blocked shared bucket)
    jar.clear(); jar.set("jk_known_device", known.replace(/.$/, known.endsWith("A") ? "B" : "A"));
    await expect(m.auth.localSignIn(e, "abcdefg1")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    jar.clear(); await m.auth.localSignIn(other, "abcdefg1"); const otherCookie = jar.get("jk_known_device")!;
    jar.clear(); jar.set("jk_known_device", otherCookie);
    await expect(m.auth.localSignIn(e, "abcdefg1")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
  it("logout, password change and reset revoke sessions server-side", async () => {
    const e = email("sess");
    await m.auth.localSignUp({ email: e, password: "abcdefg1", name: "Sessions", locale: "en" });
    const [u] = await sql`select id from auth.users where email = ${e}`;
    await sql`update auth.users set email_confirmed_at = now() where id = ${u!.id}`;
    jar.clear(); await m.auth.localSignIn(e, "abcdefg1"); const first = jar.get("jk_session")!;
    jar.clear(); await m.auth.localSignIn(e, "abcdefg1"); const second = jar.get("jk_session")!;
    expect(second).not.toBe(first);                                             // fresh token per sign-in
    jar.set("jk_session", first); await m.auth.revokeCurrentSession();
    jar.set("jk_session", first); expect(await m.auth.getCurrentUser()).toBeNull();   // replayed cookie is dead
    jar.set("jk_session", second); const me = (await m.auth.getCurrentUser())!;
    expect(me.id).toBe(u!.id);
    jar.clear(); await m.auth.localSignIn(e, "abcdefg1"); const third = jar.get("jk_session")!;
    jar.set("jk_session", second);
    await m.auth.changePassword(me, "abcdefg1", "newpass99");
    jar.set("jk_session", third); expect(await m.auth.getCurrentUser()).toBeNull();   // other sessions signed out
    jar.set("jk_session", second); expect((await m.auth.getCurrentUser())?.id).toBe(u!.id);   // this one kept
    await expect(m.auth.changePassword(me, "wrong-current1", "another11")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    const [audit] = await sql`select count(*)::int n from public.audit_logs where actor_id = ${u!.id} and action = 'auth.password_changed'`;
    expect(audit!.n).toBe(1);
    const [stored] = await sql`select password_hash from local_auth.credentials where user_id = ${u!.id}`;
    expect(String(stored!.password_hash).startsWith("scrypt" + "$65536,8,1" + "$")).toBe(true);   // current parameters
  });
  it("upgrades legacy (Phase 1) password hashes at the next successful sign-in", async () => {
    const e = email("legacy");
    await m.auth.localSignUp({ email: e, password: "abcdefg1", name: "Legacy", locale: "en" });
    const { scryptSync, randomBytes } = await import("node:crypto");
    const salt = randomBytes(16);
    const legacy = ["scrypt", salt.toString("base64"), scryptSync("abcdefg1", salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64")].join("$");
    await sql`update local_auth.credentials c set password_hash = ${legacy} from auth.users u where u.id = c.user_id and u.email = ${e}`;
    jar.clear(); await m.auth.localSignIn(e, "abcdefg1");
    const [r] = await sql`select password_hash from local_auth.credentials c join auth.users u on u.id = c.user_id where u.email = ${e}`;
    expect(String(r!.password_hash).startsWith("scrypt" + "$65536,8,1" + "$")).toBe(true);
  });
  it("re-authentication is required for sensitive actions and expires", async () => {
    const admin = await adminWithHousehold();
    await sql`update local_auth.sessions set reauth_at = null where user_id = ${admin.id}`;
    await expect(m.auth.requireRecentAuth()).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    const { hashPassword } = await import("@/lib/server/crypto");
    await sql`insert into local_auth.credentials (user_id, password_hash) values (${admin.id}, ${await hashPassword("adminpass1")})`;
    await expect(m.auth.reauthenticate(admin, "nope-nope1")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await m.auth.reauthenticate(admin, "adminpass1");
    await expect(m.auth.requireRecentAuth()).resolves.toBeUndefined();
    await sql`update local_auth.sessions set reauth_at = now() - interval '11 minutes' where user_id = ${admin.id}`;
    await expect(m.auth.requireRecentAuth()).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
  });
  it("verifies email from the outbox link and resets password with a one-time token", async () => {
    const e = email("verify");
    await m.auth.localSignUp({ email: e, password: "abcdefg1", name: "Verify", locale: "kn" });
    const [mail] = await sql`select link from local_auth.mail_outbox where to_email = ${e} order by id desc limit 1`;
    const token = new URL(mail!.link).searchParams.get("token")!;
    await m.auth.localVerifyEmail(token);
    await expect(m.auth.localVerifyEmail(token)).rejects.toMatchObject({ code: "TOKEN_INVALID" });
    const u = await m.auth.getCurrentUser();
    expect(u?.emailVerified).toBe(true);
    expect(u?.locale).toBe("kn");
    await m.auth.localRequestReset(e);
    const [reset] = await sql`select link from local_auth.mail_outbox where to_email = ${e} and link like '%reset%' order by id desc limit 1`;
    const rt = new URL(reset!.link).searchParams.get("token")!;
    await m.auth.localResetPassword(rt, "newpass22");
    await expect(m.auth.localResetPassword(rt, "another33")).rejects.toMatchObject({ code: "TOKEN_INVALID" });
    await expect(m.auth.localSignIn(e, "newpass22")).resolves.toBeTypeOf("string");
  });
});

d("physical device: provisioning, pairing, telemetry and commands", () => {
  it("runs the full device protocol with replay and validation protections", async () => {
    const eng = await user(email("svc-eng"));
    const prov = await m.devices.provisionDevice(eng, "Kitchen");
    const admin = await adminWithHousehold();
    await m.households.pairDevice(admin, admin.membership!.householdId, prov.pairingCode.toLowerCase());
    await expect(m.households.pairDevice(admin, admin.membership!.householdId, prov.pairingCode)).rejects.toMatchObject({ code: "PAIRING_CODE_INVALID" });

    await expect(m.devices.authenticateDevice(deviceReq(prov.deviceId, "wrong-secret-wrong-secret"))).rejects.toMatchObject({ code: "DEVICE_UNAUTHORIZED" });
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    expect(dev.householdId).toBe(admin.membership!.householdId);

    const r1 = await m.devices.ingestTelemetry(dev, telemetry([1, 2, 3]));
    expect(r1).toMatchObject({ inserted: 3, duplicates: 0, gaps: 0 });
    const r2 = await m.devices.ingestTelemetry(dev, telemetry([3, 6]));     // 3 is a replayed duplicate, 4-5 missing
    expect(r2).toMatchObject({ inserted: 1, duplicates: 1, gaps: 1 });
    const [gap] = await sql`select quality_flags from public.sensor_readings where device_id = ${dev.id} and sequence_number = 6`;
    expect(gap!.quality_flags).toContain("gap_2");

    let status = await m.queries.householdStatus(admin as never);
    expect(status.state).toBe("no_warning");
    expect(status.temperature).toBe(27.1);

    await m.devices.ingestTelemetry(dev, { ...telemetry([7], { warning: true, mq6: 400 }) });
    status = await m.queries.householdStatus(admin as never);
    expect(status.state).toBe("possible_leak");
    expect(status.activeLeak?.isSimulation).toBe(false);

    const cmd = await m.commands.requestShutoff(admin.id, dev.id, "svc-key-0001", status.activeLeak!.id);
    expect(cmd.status).toBe("QUEUED");
    const [delivered] = await m.db.asService((tx) => m.commands.fetchCommands(tx, dev.id, false));
    expect(delivered!.status).toBe("DELIVERED");

    const ack = (over: Partial<Parameters<typeof m.commands.acknowledgeCommand>[3]>) => m.db.asService((tx) =>
      m.commands.acknowledgeCommand(tx, dev.id, false, { commandId: cmd.id, nonce: delivered!.nonce, result: "executed", relayState: false, valveMode: "simulated", ...over }));
    expect(await ack({ nonce: "not-the-nonce" })).toMatchObject({ accepted: false, reason: "nonce_mismatch" });
    expect(await ack({ valveMode: "physical" })).toMatchObject({ accepted: false, reason: "valve_not_validated" });
    expect(await m.db.asService((tx) => m.commands.acknowledgeCommand(tx, dev.id, true, { commandId: cmd.id, nonce: delivered!.nonce, result: "executed", relayState: false, valveMode: "simulated" })))
      .toMatchObject({ accepted: false, reason: "simulation_mismatch" });
    expect(await ack({})).toMatchObject({ accepted: true });
    expect(await ack({})).toMatchObject({ accepted: false, reason: "invalid_state_ACKNOWLEDGED" });   // replayed ack

    status = await m.queries.householdStatus(admin as never);
    expect(status.state).toBe("isolation_unverified");   // executed, but no position sensor
    expect(status.command?.status).toBe("ACKNOWLEDGED");
  });

  it("revoked credentials stop a replaced device from posting", async () => {
    const eng = await user(email("svc-eng2"));
    const prov = await m.devices.provisionDevice(eng, "Old unit");
    const admin = await adminWithHousehold();
    await m.households.pairDevice(admin, admin.membership!.householdId, prov.pairingCode);
    await m.households.unpairDevice(admin, prov.deviceId);
    await expect(m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret))).rejects.toMatchObject({ code: "DEVICE_UNAUTHORIZED" });
  });

  it("opens a DEVICE_OFFLINE alert for a silent device", async () => {
    const eng = await user(email("svc-eng3"));
    const prov = await m.devices.provisionDevice(eng, "Quiet unit");
    const admin = await adminWithHousehold();
    await m.households.pairDevice(admin, admin.membership!.householdId, prov.pairingCode);
    await sql`update public.devices set last_seen_at = now() - interval '10 minutes' where id = ${prov.deviceId}`;
    await m.devices.sweepOffline();
    const [a] = await sql`select type, status from public.alert_events where device_id = ${prov.deviceId}`;
    expect(a).toMatchObject({ type: "DEVICE_OFFLINE", status: "active" });
    const status = await m.queries.householdStatus(admin as never);
    expect(status.state).toBe("offline");
  });
});

d("simulation service", () => {
  async function practiceHousehold() {
    const admin = await adminWithHousehold();
    const vid = await m.households.createVirtualDevice(admin, admin.membership!.householdId);
    return { admin, vid };
  }
  async function runAll(u: Awaited<ReturnType<typeof adminWithHousehold>>, id: string) {
    for (let i = 0; i < 10; i++) { const r = await m.sim.tickSimulation(u, id, 20); if (r.status !== "running") break; }
    return m.sim.sessionSnapshot(u, id);
  }

  it("household practice: ignored warning isolates locally, alerts are marked simulation", async () => {
    const { admin, vid } = await practiceHousehold();
    await expect(m.sim.startSimulation(admin, { deviceId: vid, scenario: "user_ignores", mode: "practice" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const id = await m.sim.startSimulation(admin, { deviceId: vid, scenario: "normal_ambient", mode: "practice" });
    await m.sim.tickSimulation(admin, id, 5);
    let s = await m.queries.householdStatus(admin as never);
    expect(s.state).toBe("no_warning");
    await expect(m.sim.startSimulation(admin, { deviceId: vid, scenario: "user_ignores", mode: "synthetic" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const id2 = await m.sim.startSimulation(admin, { deviceId: vid, scenario: "user_acknowledges", mode: "practice" });
    const snap = await runAll(admin, id2);
    expect(snap.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["warning_raised", "local_isolation"]));
    const [ack] = await sql`select count(*)::int n from public.alert_acknowledgements k join public.alert_events a on a.id = k.alert_id where a.device_id = ${vid}`;
    expect(ack!.n).toBe(1);
    const [real] = await sql`select count(*)::int n from public.sensor_readings where device_id = ${vid}`;
    expect(real!.n).toBe(0);
    s = await m.queries.householdStatus(admin as never);
    expect(s.latestAlert?.isSimulation).toBe(true);
  });

  it("lab scenarios run only on lab devices; replay is stored as REPLAY", async () => {
    const engId = await user(email("svc-sysadmin"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${engId}`;
    const eng = await signIn(engId);
    const lab = await m.sim.getOrCreateLabDevice(eng);
    const { vid } = await practiceHousehold();
    const eng2 = await signIn(engId);
    await expect(m.sim.startSimulation(eng2, { deviceId: vid, scenario: "gradual_mq6", mode: "synthetic" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const id = await m.sim.startSimulation(eng2, { deviceId: lab, scenario: "duplicate_command", mode: "synthetic", seed: 3 });
    await runAll(eng2, id);
    const cmds = await sql`select status from public.device_commands where device_id = ${lab}`;
    expect(cmds).toHaveLength(1);

    const replay = [...Array(6)].map(() => ({ mq6: 239, mq2: 775, temperature: 27.1, humidity: 44.6, ir: false }));
    const rid = await m.sim.startSimulation(eng2, { deviceId: lab, scenario: "replay", mode: "replay", replay });
    const snap = await runAll(eng2, rid);
    expect(snap.status).toBe("completed");
    expect(new Set(snap.readings.map((r) => r.data_source))).toEqual(new Set(["REPLAY"]));
    const [open] = await sql`select count(*)::int n from public.alert_events where device_id = ${lab} and status = 'active'`;
    expect(open!.n).toBe(0);
  });

  it("valve failure and expiry end in FAILED / EXPIRED, never in executed", async () => {
    const engId = await user(email("svc-sysadmin2"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${engId}`;
    const eng = await signIn(engId);
    const lab = await m.sim.getOrCreateLabDevice(eng);
    for (const [sc, expected] of [["simulated_valve_failure", "FAILED"], ["expired_command", "EXPIRED"]] as const) {
      const id = await m.sim.startSimulation(eng, { deviceId: lab, scenario: sc, mode: "synthetic" });
      await runAll(eng, id);
      const [c] = await sql`select status from public.device_commands where device_id = ${lab} order by requested_at desc limit 1`;
      expect(c!.status).toBe(expected);
    }
  });
});

d("membership changes take effect immediately", () => {
  it("a removed member can no longer load household status", async () => {
    const admin = await adminWithHousehold();
    const e = email("svc-member");
    const mid = await user(e);
    const token = "t".repeat(40);
    await as(admin.id, (tx) => tx`select public.create_invitation(${admin.membership!.householdId}, ${e}, ${sha(token)}, 72)`);
    const member = await signIn(mid);
    await m.households.acceptInvitation(member, token);
    const joined = await signIn(mid);
    expect(joined.membership?.role).toBe("member");
    await signIn(admin.id);
    await m.households.removeMember(admin, admin.membership!.householdId, mid);
    const after = await signIn(mid);
    expect(after.membership).toBeNull();
  });
});

d("abandoned simulations", () => {
  it("are stopped after 5 minutes without a tick and their simulated alerts cleared", async () => {
    const admin = await adminWithHousehold();
    const vid = await m.households.createVirtualDevice(admin, admin.membership!.householdId);
    const id = await m.sim.startSimulation(admin, { deviceId: vid, scenario: "user_acknowledges", mode: "practice" });
    await m.sim.tickSimulation(admin, id, 12);
    expect((await m.queries.householdStatus(admin as never)).activeLeak).not.toBeNull();
    await sql`update public.simulation_sessions set last_tick_at = now() - interval '6 minutes' where id = ${id}`;
    await m.sim.stopAbandonedSimulations(admin.membership!.householdId);
    const s = await m.queries.householdStatus(admin as never);
    expect(s.activeLeak).toBeNull();
    expect(s.simulation).toBeNull();
  });
});
