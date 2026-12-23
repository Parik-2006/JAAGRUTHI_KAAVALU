/* Phase 4.5: the application's household features running in DATABASE tenancy mode against real,
 * provisioned household databases (throwaway jk_tt_ databases, test control plane jk45_control_test).
 * The web runtime identity is the restricted control-plane login jk_app_t45 (not a superuser); household
 * databases are reached only through the tenant router with per-household credentials. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { TEST_URL, harness, applyHarnessEnv } from "./harness";
import { closeFixtures, cpAdmin, credentials, newUser, provisionCtx, tenantConn } from "./fixtures";
import { provisionTenant } from "../../src/lib/server/tenancy/provision";
import { TENANT_SCHEMA_VERSION } from "../../src/lib/server/tenancy/version";

if (harness) applyHarnessEnv(harness);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));

const d = TEST_URL && harness ? describe : describe.skip;
type Mods = {
  devices: typeof import("@/lib/server/services/devices"); households: typeof import("@/lib/server/services/households");
  commands: typeof import("@/lib/server/services/commands"); queries: typeof import("@/lib/server/queries");
  tdev: typeof import("@/lib/server/tenancy/devices"); db: typeof import("@/lib/server/db");
  analytics: typeof import("@/lib/server/analytics/service"); pools: typeof import("@/lib/server/tenancy/pools");
  sim: typeof import("@/lib/server/services/simulation");
  incidents: typeof import("@/lib/server/services/incidents");
};
let m: Mods;

type U = { id: string; email: string; displayName: string; emailVerified: boolean; systemRole: "user" | "system_admin"; locale: "en";
  membership: { householdId: string; householdName: string; role: "admin" | "member" } };
const asUserObj = (id: string, hid: string, role: "admin" | "member" = "admin"): U =>
  ({ id, email: `${id}@t45.local`, displayName: "", emailVerified: true, systemRole: "user", locale: "en", membership: { householdId: hid, householdName: "Home", role } });

async function household(tag: string) {
  const admin = await newUser(`${tag}-admin`);
  const [r] = await cpAdmin().begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: admin, role: "authenticated" })}, true)`;
    await tx.unsafe("set local role authenticated");
    return tx`select public.create_household(${`Home ${tag}`}) as id`;
  });
  const hid = r!.id as string;
  const res = await provisionTenant(provisionCtx(), hid);
  return { admin: asUserObj(admin, hid), hid, db: res.database };
}

const deviceReq = (id: string, secret: string) => new NextRequest("http://localhost/api/device/telemetry", { headers: { authorization: `Bearer ${id}.${secret}` } });
function telemetry(seqs: number[], opts: { warning?: boolean; mq6?: number; boot?: string; uptime?: number } = {}) {
  const up = opts.uptime ?? 100_000;
  return {
    boot_id: opts.boot ?? "boot1", firmware_version: "1.0.0", uptime_ms: up, sample_interval_ms: 2500, warming_up: false,
    local_warning: !!opts.warning, software_simulation: false,
    baselines: { mq6: 239, mq2: 775 }, thresholds: { mq6: 339, mq2: 1007 }, valve: { reported: "open" as const, mode: "simulated" as const },
    readings: seqs.map((s) => ({ seq: s, uptime_ms: up - (seqs.at(-1)! - s) * 2500, mq6: opts.mq6 ?? 240, mq2: 776, t: 27.1, h: 44.6, ir: false,
      mq6_valid: true, mq2_valid: true, dht_valid: true })),
  };
}

/** Direct read of a household database as its own runtime login (test-only inspection). */
async function inTenant<T>(hid: string, db: string, q: (tx: import("postgres").TransactionSql) => Promise<T>) {
  const c = await credentials(hid);
  const conn = tenantConn(db, c.runtime.login, c.runtime.password);
  try {
    return await conn.begin(async (tx) => { await tx.unsafe("set local role jk_tenant_service"); return q(tx); }) as T;
  } finally { await conn.end(); }
}

d("database tenancy mode: household features on household databases", () => {
  let A: Awaited<ReturnType<typeof household>>, B: Awaited<ReturnType<typeof household>>;
  let eng: string;

  beforeAll(async () => {
    m = {
      devices: await import("@/lib/server/services/devices"), households: await import("@/lib/server/services/households"),
      commands: await import("@/lib/server/services/commands"), queries: await import("@/lib/server/queries"),
      tdev: await import("@/lib/server/tenancy/devices"), db: await import("@/lib/server/db"),
      analytics: await import("@/lib/server/analytics/service"), pools: await import("@/lib/server/tenancy/pools"),
      sim: await import("@/lib/server/services/simulation"),
      incidents: await import("@/lib/server/services/incidents"),
    };
    A = await household("dm-a");
    B = await household("dm-b");
    eng = await newUser("dm-eng");
  }, 120_000);
  afterAll(async () => {
    await m?.pools.tenantPools().shutdown();
    await m?.db.db().end({ timeout: 2 });
    await closeFixtures();
  });

  it("runs as the restricted control-plane login, not a superuser", async () => {
    const [r] = await m.db.db()`select current_user as u, rolsuper from pg_roles where rolname = current_user`;
    expect(r).toEqual({ u: "jk_app_t45", rolsuper: false });
  });

  it("telemetry, alerts and commands are stored in the device's household database only", async () => {
    const prov = await m.devices.provisionDevice(eng, "Kitchen");
    await m.households.pairDevice(A.admin, A.hid, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    expect(dev.householdId).toBe(A.hid);

    expect(await m.devices.ingestTelemetry(dev, telemetry([1, 2, 3]))).toMatchObject({ inserted: 3, duplicates: 0, gaps: 0 });
    expect(await m.devices.ingestTelemetry(dev, telemetry([3, 6]))).toMatchObject({ inserted: 1, duplicates: 1, gaps: 1 });

    const inA = await inTenant(A.hid, A.db, (tx) => tx`select sequence_number::int s, assignment_generation::int g, quality_flags from public.sensor_readings order by 1`);
    expect(inA.map((r) => r.s)).toEqual([1, 2, 3, 6]);
    expect(new Set(inA.map((r) => r.g))).toEqual(new Set([1]));
    expect(inA.at(-1)!.quality_flags).toContain("gap_2");
    // the control plane holds no readings for it, and household B's database holds nothing
    const [cpCount] = await cpAdmin()`select count(*)::int n from public.sensor_readings where device_id = ${prov.deviceId}`;
    expect(cpCount!.n).toBe(0);
    expect((await inTenant(B.hid, B.db, (tx) => tx`select count(*)::int n from public.sensor_readings`))[0]!.n).toBe(0);
    // contact projected to the control plane (platform connectivity / offline detection)
    const [seen] = await cpAdmin()`select last_seen_at, firmware_version from public.devices where id = ${prov.deviceId}`;
    expect(seen!.last_seen_at).not.toBeNull();
    expect(seen!.firmware_version).toBe("1.0.0");

    let status = await m.queries.householdStatus(A.admin as never);
    expect(status.state).toBe("no_warning");
    expect(status.temperature).toBe(27.1);

    await m.devices.ingestTelemetry(dev, telemetry([7], { warning: true, mq6: 400 }));
    status = await m.queries.householdStatus(A.admin as never);
    expect(status.state).toBe("possible_leak");
    const alerts = await m.queries.alertsList(A.admin as never);
    expect(alerts.active.map((a) => a.type)).toContain("POSSIBLE_LEAK");
    // notification delivery logs are household data too
    expect((await inTenant(A.hid, A.db, (tx) => tx`select count(*)::int n from public.notification_logs`))[0]!.n).toBeGreaterThan(0);

    const cmd = await m.commands.requestShutoff(A.admin.id, dev.id, "dm-key-0001", status.activeLeak!.id, A.hid);
    expect(cmd.status).toBe("QUEUED");
    const delivered = await m.tdev.deviceCommandTx(dev, async (tx) => [...await m.commands.fetchCommands(tx, dev.id, false)], []);
    expect(delivered[0]!.status).toBe("DELIVERED");
    const ack = await m.tdev.deviceCommandTx(dev, (tx) => m.commands.acknowledgeCommand(tx, dev.id, false,
      { commandId: cmd.id, nonce: delivered[0]!.nonce, result: "executed", relayState: false, valveMode: "simulated" }), { accepted: false as const, reason: "x" });
    expect(ack).toMatchObject({ accepted: true });
    expect((await inTenant(A.hid, A.db, (tx) => tx`select status::text s, assignment_generation::int g from public.device_commands where id = ${cmd.id}`))[0])
      .toEqual({ s: "ACKNOWLEDGED", g: 1 });
    status = await m.queries.householdStatus(A.admin as never);
    expect(status.command?.status).toBe("ACKNOWLEDGED");

    // analytics, timeline and activity read the household database (and names from the control plane)
    const { parseRange } = await import("@/lib/domain/analytics");
    const pr = parseRange({ range: "24h" });
    if (!pr.ok) throw new Error("range");
    const a = await m.analytics.householdAnalytics(A.admin as never, pr.value);
    expect(a.sensor.buckets.reduce((s, b) => s + b.n, 0)).toBe(5);   // readings 1, 2, 3, 6 and the leak reading 7
    expect(a.commands.total).toBe(1);
    const tl = await m.queries.timeline(A.admin as never, 7);
    expect(tl.some((e) => e.kind === "command")).toBe(true);
    const act = await m.analytics.householdActivity(A.admin as never, "all", null);
    expect(act.items.some((i) => i.action === "command.request")).toBe(true);    // household database
    expect(act.items.some((i) => i.action === "device.pair")).toBe(true);        // control plane
  });

  it("live dashboard: USB bridge readings land in the household database and are read back through household RLS", async () => {
    const { parseLine, telemetryBody } = await import("../../scripts/bridge/protocol");
    const live = await import("@/lib/server/live");
    const H = await household("dm-live");
    // the household administrator registers the unit directly (no system console)
    const prov = await m.households.registerHouseholdDevice(H.admin as never, "Kitchen");
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    const s = parseLine('@JK {"v":1,"fw":"jk-usb-1.0.0","boot":"dm0live1","seq":1,"up":2500,"int":2500,"mq6":310,"mq2":720,"b6":300,"b2":700,"t6":400,"t2":910,' +
      '"t":27.5,"h":58.0,"dht":true,"ir":true,"g":true,"r":false,"bl":"blinking","bz":false,"hc":2,"hr":3,"cal":"ready","sim":false,"warn":false,"st":"BELOW_TEST_THRESHOLDS",' +
      '"xm":true,"xi":true,"xa":false,"xn":1,"xr":3,"x6":700,"x2":1800,"xh6":650,"xh2":1650,"xt":30.0,"xts":false,"xw":120,"xs":false}')!;
    const now = Date.now();
    expect(await m.devices.ingestTelemetry(dev, telemetryBody([{ ...s, at: now }], now))).toMatchObject({ inserted: 1 });
    const [row] = await inTenant(H.hid, H.db, (tx) => tx`select blue_led_mode, high_reading_count::int hc, baseline_ready, assignment_generation::int g,
      exp_enabled, exp_alarm, exp_high_count::int xn, exp_config ->> 'mq2' x2 from public.sensor_readings`);
    expect(row).toEqual({ blue_led_mode: "blinking", hc: 2, baseline_ready: true, g: 1, exp_enabled: true, exp_alarm: false, xn: 1, x2: "1800" });
    const snap = await live.liveSnapshot(H.admin as never, null);
    expect(snap.device?.serial).toBe(prov.serial);
    expect(snap.latest).toMatchObject({ blueMode: "blinking", highCount: 2, highRequired: 3, baselineReady: true, expEnabled: true, expCount: 1, expRequired: 3 });
    // another household's member never sees it
    expect((await live.liveSnapshot(A.admin as never, null)).latest?.id ?? null).not.toBe(snap.latest!.id);
  });

  it("Phase 5: family responses and the incident timeline live in the household database only", async () => {
    const H = await household("dm-p5");
    const prov = await m.devices.provisionDevice(eng, "Kitchen P5");
    await m.households.pairDevice(H.admin, H.hid, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    await m.devices.ingestTelemetry(dev, telemetry([1], { warning: true, mq6: 400 }));
    const status = await m.queries.householdStatus(H.admin as never);
    expect(status.state).toBe("possible_leak");
    const alertId = status.activeLeak!.id;
    // tenant schema 0002 is applied (incident_responses + definer function exist in the household database)
    const [v] = await inTenant(H.hid, H.db, (tx) => tx`select to_regclass('public.incident_responses') is not null t,
      to_regprocedure('public.record_incident_response(uuid,text)') is not null f`);
    expect(v).toEqual({ t: true, f: true });

    expect(await m.incidents.recordResponse(H.admin as never, alertId, "outside")).toEqual({ result: "recorded" });
    expect(await m.incidents.recordResponse(H.admin as never, alertId, "outside")).toEqual({ result: "unchanged" });
    const rows = await inTenant(H.hid, H.db, (tx) => tx`select status, user_id::text u from public.incident_responses where alert_id = ${alertId}`);
    expect(rows).toEqual([{ status: "outside", u: H.admin.id }]);
    const [cp] = await cpAdmin()`select count(*)::int n from public.incident_responses where alert_id = ${alertId}`;
    expect(cp!.n).toBe(0);   // never dual-written to the control plane

    const after = await m.queries.householdStatus(H.admin as never);
    expect(after.activeLeak).toMatchObject({ ackedByMe: true, myResponse: "outside", outsideCount: 1 });
    const det = await m.incidents.incidentDetail(H.admin as never, alertId);
    expect(det.timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(["started", "acknowledged", "response"]));
    // another household's member cannot record a response through the router
    await expect(m.incidents.recordResponse(A.admin as never, alertId, "outside")).rejects.toBeTruthy();
    const ready = await m.incidents.householdReadiness(H.admin as never);
    expect(ready.members).toBe(1);
  }, 120_000);

  it("Phase 5.1: push retries run per household database; a household whose database cannot be used does not block the others", async () => {
    const notif = await import("@/lib/server/services/notifications");
    let fail = true;
    const restore = notif.setPushSenderForTests(async () => { if (fail) throw Object.assign(new Error("x"), { statusCode: 503 }); });
    const H = await household("dm-retry"), K = await household("dm-retry-k");
    const pushRows = (X: typeof H) => inTenant(X.hid, X.db, (tx) => tx`select status, attempts from public.notification_logs where channel = 'push'`);
    try {
      for (const X of [H, K]) {
        await cpAdmin()`insert into public.notification_subscriptions (user_id, endpoint, p256dh, auth_key) values (${X.admin.id}, ${`https://fcm.googleapis.com/fcm/send/${X.hid}`}, 'k', 'a')`;
        const prov = await m.devices.provisionDevice(eng, `Retry ${X.hid.slice(0, 6)}`);
        await m.households.pairDevice(X.admin, X.hid, prov.pairingCode);
        const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
        await m.devices.ingestTelemetry(dev, telemetry([1], { warning: true, mq6: 400 }));   // alert -> push fails (503) -> queued
        expect(await pushRows(X)).toEqual([{ status: "queued", attempts: 1 }]);
      }
      // K's database now needs an upgrade (unusable); both retries are due; the push service recovers
      await cpAdmin()`update public.tenant_databases set status = 'upgrade_required' where household_id = ${K.hid}`;
      for (const X of [H, K]) await inTenant(X.hid, X.db, (tx) => tx`update public.notification_logs set next_attempt_at = now() - interval '1 second' where channel = 'push'`);
      fail = false;
      expect(await notif.processPushRetries()).toBeGreaterThanOrEqual(1);
      expect(await pushRows(H)).toEqual([{ status: "sent", attempts: 2 }]);
      expect(await pushRows(K)).toEqual([{ status: "queued", attempts: 1 }]);   // left for a later pass, not lost
      const [cp] = await cpAdmin()`select count(*)::int n from public.notification_logs where household_id in (${H.hid}, ${K.hid})`;
      expect(cp!.n).toBe(0);                                                     // outcomes live in the household databases only
      // once K is usable again its retry goes through on the next pass
      await cpAdmin()`update public.tenant_databases set status = 'ready' where household_id = ${K.hid}`;
      await notif.processPushRetries();
      expect(await pushRows(K)).toEqual([{ status: "sent", attempts: 2 }]);
    } finally {
      restore();
      await cpAdmin()`update public.tenant_databases set status = 'ready' where household_id = ${K.hid}`;
    }
  }, 180_000);

  it("Phase 5.1: one unreachable household database fails alone in a concurrent burst; the others are served and it recovers", async () => {
    const hs = [await household("dm-iso-v"), await household("dm-iso-1"), await household("dm-iso-2"), await household("dm-iso-3")];
    const victim = hs[0]!;
    for (const x of hs) await m.queries.householdStatus(x.admin as never);                // warm pools for all four
    await cpAdmin().unsafe(`alter database "${victim.db}" allow_connections false`);
    await cpAdmin()`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${victim.db}`;
    try {
      const out = await Promise.allSettled(hs.map((x) => m.queries.householdStatus(x.admin as never)));
      expect(out[0]!.status).toBe("rejected");
      expect((out[0] as PromiseRejectedResult).reason).toMatchObject({ code: "TENANT_UNAVAILABLE", status: 503 });
      expect(out.slice(1).map((o) => o.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
      // while it backs off, requests for it fail fast instead of tying up the server
      const t0 = Date.now();
      await expect(m.queries.householdStatus(victim.admin as never)).rejects.toMatchObject({ code: "TENANT_UNAVAILABLE" });
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      await cpAdmin().unsafe(`alter database "${victim.db}" allow_connections true`);
    }
    // after the back-off window it is served again, without a restart
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) {
      ok = await m.queries.householdStatus(victim.admin as never).then(() => true, () => false);
      if (!ok) await new Promise((r) => setTimeout(r, 500));
    }
    expect(ok).toBe(true);
  }, 120_000);

  it("a user who is not a member of household A cannot route to its database (403, no fallback)", async () => {
    const stranger = asUserObj(await newUser("dm-stranger"), A.hid);
    await expect(m.queries.householdStatus(stranger as never)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    // a member of B claiming A's household id in their session object still fails at the control plane
    await expect(m.queries.alertsList({ ...B.admin, membership: { ...B.admin.membership, householdId: A.hid } } as never)).rejects.toMatchObject({ status: 403 });
  });

  it("Phase 5.1 (scenario I): restoring an older household backup revives neither a removed member nor an expired shut-off command", async () => {
    const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
    const { backupTenant, replaceFromBackup } = await import("../../src/lib/server/tenancy/backup");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk51-restore-"));
    try {
      const H = await household("dm-restore");
      const member = await newUser("dm-restore-member");
      await cpAdmin()`insert into public.household_members (household_id, user_id, role, occupies_seat) values (${H.hid}, ${member}, 'member', true)`;
      const mu = asUserObj(member, H.hid, "member");
      expect((await m.queries.householdStatus(mu as never)).state).toBeTruthy();       // the member can read now
      const prov = await m.devices.provisionDevice(eng, "Restore kitchen");
      await m.households.pairDevice(H.admin, H.hid, prov.pairingCode);
      const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
      await m.devices.ingestTelemetry(dev, telemetry([1], { warning: true, mq6: 400 }));
      const st = await m.queries.householdStatus(H.admin as never);
      const cmd = await m.commands.requestShutoff(H.admin.id, dev.id, "dm-restore-0001", st.activeLeak!.id, H.hid);
      expect(cmd.status).toBe("QUEUED");
      // the backup captures a queued command that will have expired by the time the backup is restored
      await inTenant(H.hid, H.db, (tx) => tx`update public.device_commands set expires_at = now() + interval '2 seconds' where id = ${cmd.id}`);
      const man = await backupTenant(provisionCtx(), H.hid, dir);
      // after the backup: the member is removed (control plane), time passes beyond the command's expiry
      await cpAdmin()`delete from public.household_members where household_id = ${H.hid} and user_id = ${member}`;
      await new Promise((r) => setTimeout(r, 3000));
      m.pools.tenantPools().invalidate(H.db);
      await replaceFromBackup(provisionCtx(), path.join(dir, man.archive), H.db);
      // the restored household database still holds the command as QUEUED, but it is never delivered or executed
      const [raw] = await inTenant(H.hid, H.db, (tx) => tx`select status::text s from public.device_commands where id = ${cmd.id}`);
      expect(raw!.s).toBe("QUEUED");
      const delivered = await m.tdev.deviceCommandTx(dev, async (tx) => [...await m.commands.fetchCommands(tx, dev.id, false)], []);
      expect(delivered).toEqual([]);
      const [after] = await inTenant(H.hid, H.db, (tx) => tx`select status::text s, failure_reason r from public.device_commands where id = ${cmd.id}`);
      expect(after).toEqual({ s: "EXPIRED", r: "expired" });
      // membership lives in the control plane, which a household restore does not touch: still refused
      await expect(m.queries.householdStatus(mu as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await m.queries.householdStatus(H.admin as never)).state).toBeTruthy();   // the administrator is served from the restored database
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 240_000);

  it("membership removal takes effect on the very next request (fail closed)", async () => {
    const member = await newUser("dm-member");
    await cpAdmin()`insert into public.household_members (household_id, user_id, role, occupies_seat) values (${A.hid}, ${member}, 'member', true)`;
    const u = asUserObj(member, A.hid, "member");
    expect((await m.queries.alertsList(u as never)).active.length).toBeGreaterThanOrEqual(0);
    await cpAdmin()`delete from public.household_members where household_id = ${A.hid} and user_id = ${member}`;
    await expect(m.queries.alertsList(u as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a household whose database is not ready fails closed with 503 while other households keep working", async () => {
    await cpAdmin()`update public.tenant_databases set status = 'failed' where household_id = ${B.hid}`;
    try {
      await expect(m.queries.householdStatus(B.admin as never)).rejects.toMatchObject({ code: "TENANT_NOT_READY", status: 503 });
      expect((await m.queries.householdStatus(A.admin as never)).device).not.toBeNull();
    } finally {
      await cpAdmin()`update public.tenant_databases set status = 'ready' where household_id = ${B.hid}`;
    }
  });

  it("an incompatible schema version is refused (TENANT_UPGRADE_REQUIRED), never used", async () => {
    await cpAdmin()`update public.tenant_databases set schema_version = 99 where household_id = ${B.hid}`;
    try {
      await expect(m.queries.householdStatus(B.admin as never)).rejects.toMatchObject({ code: "TENANT_UPGRADE_REQUIRED", status: 503 });
    } finally {
      await cpAdmin()`update public.tenant_databases set schema_version = ${TENANT_SCHEMA_VERSION} where household_id = ${B.hid}`;
    }
  });

  it("reassignment: generations route telemetry to the new household and quarantine readings that are not attributable", async () => {
    const prov = await m.devices.provisionDevice(eng, "Mover");
    // household A already has a physical device, so use fresh households for the move
    const H1 = await household("dm-h1");
    const H2 = await household("dm-h2");
    await m.households.pairDevice(H1.admin, H1.hid, prov.pairingCode);
    const dev1 = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    await m.devices.ingestTelemetry(dev1, telemetry([1, 2], { boot: "b1" }));

    // a reading sampled (by its uptime) ~15 minutes before the device was paired is not attributable
    const early = { ...telemetry([5], { boot: "b-old", uptime: 1_000_000 }), readings: [{ ...telemetry([5]).readings[0]!, seq: 5, uptime_ms: 100_000 }] };
    expect(await m.devices.ingestTelemetry(dev1, early)).toMatchObject({ inserted: 0, quarantined: 1 });
    const [q] = await inTenant(H1.hid, H1.db, (tx) => tx`select reason from public.telemetry_quarantine where boot_id = 'b-old'`);
    expect(q!.reason).toBe("before_assignment");

    // move: unpair from H1 (registry generation 2: released) ...
    await cpAdmin()`update public.devices set household_id = null, state = 'unpaired' where id = ${prov.deviceId}`;
    // ... a racing upload from the old routing: the registry no longer assigns it, nothing is stored anywhere
    const lost = await m.devices.ingestTelemetry(dev1, telemetry([3], { boot: "b1" }));
    expect(lost).toMatchObject({ inserted: 0, quarantined: 0, discarded: 1, unassigned: true });   // not stored anywhere
    // ... then pair to H2 (generation 3)
    await cpAdmin()`update public.devices set household_id = ${H2.hid}, state = 'active', paired_at = now() where id = ${prov.deviceId}`;
    const [g] = await cpAdmin()`select assignment_generation::int g from public.devices where id = ${prov.deviceId}`;
    expect(g!.g).toBe(3);
    const dev2 = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    expect(dev2.householdId).toBe(H2.hid);
    expect(await m.devices.ingestTelemetry(dev2, telemetry([10, 11], { boot: "b2" }))).toMatchObject({ inserted: 2 });
    const inH2 = await inTenant(H2.hid, H2.db, (tx) => tx`select sequence_number::int s, assignment_generation::int g from public.sensor_readings order by 1`);
    expect(inH2).toEqual([{ s: 10, g: 3 }, { s: 11, g: 3 }]);
    const inH1 = await inTenant(H1.hid, H1.db, (tx) => tx`select sequence_number::int s from public.sensor_readings order by 1`);
    expect(inH1.map((r) => r.s)).toEqual([1, 2]);     // nothing of the new household leaked into the old one

    // the outbox: release (H1) and attach (H2) jobs exist; applying the release expires H1's history row
    const jobs = await cpAdmin()`select kind, household_id::text h from public.tenant_jobs where payload ->> 'deviceId' = ${prov.deviceId} order by id`;
    expect(jobs.map((j) => `${j.kind}:${j.h === H1.hid ? "H1" : j.h === H2.hid ? "H2" : "?"}`)).toEqual(["device_attach:H1", "device_release:H1", "device_attach:H2"]);
    const { reconcileHouseholdDevices } = await import("@/lib/server/tenancy/reconcile");
    expect(await reconcileHouseholdDevices(H1.hid)).toMatchObject({ released: 1 });
    const [h1dev] = await inTenant(H1.hid, H1.db, (tx) => tx`select state::text, released_at from public.devices where id = ${prov.deviceId}`);
    expect(h1dev!.state).toBe("unpaired");
    expect(h1dev!.released_at).not.toBeNull();

  });

  it("a released assignment quarantines a racing upload instead of storing it (generation_mismatch)", async () => {
    const prov = await m.devices.provisionDevice(eng, "Racer");
    const H = await household("dm-race");
    await m.households.pairDevice(H.admin, H.hid, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    await m.devices.ingestTelemetry(dev, telemetry([1], { boot: "r1" }));
    // the household database has processed a release for generation 1 while the registry (stale read)
    // still says generation 1 active: the upload must not be stored as household readings
    await inTenant(H.hid, H.db, (tx) => tx`select jk_tenant.release_device(${prov.deviceId}::uuid, 1, 'test_release', now())`);
    const r = await m.devices.ingestTelemetry(dev, telemetry([2, 3], { boot: "r1" }));
    expect(r).toMatchObject({ inserted: 0, quarantined: 2 });
    const q = await inTenant(H.hid, H.db, (tx) => tx`select reason, sequence_number::int s from public.telemetry_quarantine order by 2`);
    expect(q).toEqual([{ reason: "generation_mismatch", s: 2 }, { reason: "generation_mismatch", s: 3 }]);
    expect((await inTenant(H.hid, H.db, (tx) => tx`select count(*)::int n from public.sensor_readings`))[0]!.n).toBe(1);
  });

  it("release with the registry's release time moves readings sampled after it into quarantine (after_release)", async () => {
    const prov = await m.devices.provisionDevice(eng, "Late");
    const H = await household("dm-late");
    await m.households.pairDevice(H.admin, H.hid, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    await m.devices.ingestTelemetry(dev, telemetry([1, 2, 3], { boot: "l1" }));
    const releasedAt = new Date(Date.now() - 4000);   // readings 2 and 3 (sampled within the last 5 s) are after it
    await inTenant(H.hid, H.db, (tx) => tx`select jk_tenant.release_device(${prov.deviceId}::uuid, 1, 'device_unpaired', ${releasedAt})`);
    const kept = await inTenant(H.hid, H.db, (tx) => tx`select sequence_number::int s from public.sensor_readings order by 1`);
    const moved = await inTenant(H.hid, H.db, (tx) => tx`select sequence_number::int s, reason from public.telemetry_quarantine order by 1`);
    expect(kept.map((r) => r.s)).toEqual([1]);
    expect(moved).toEqual([{ s: 2, reason: "after_release" }, { s: 3, reason: "after_release" }]);
  });

  it("practice simulation runs in the household database (virtual device attached on creation)", async () => {
    const H = await household("dm-sim");
    const vid = await m.households.createVirtualDevice(H.admin as never, H.hid);
    const id = await m.sim.startSimulation(H.admin as never, { deviceId: vid, scenario: "normal_ambient", mode: "practice" });
    await m.sim.tickSimulation(H.admin as never, id, 20);
    const snap = await m.sim.sessionSnapshot(H.admin as never, id);
    expect(snap.readings.length).toBeGreaterThan(0);
    const [n] = await inTenant(H.hid, H.db, (tx) => tx`select count(*)::int n from public.simulation_readings where session_id = ${id}`);
    expect(n!.n).toBe(snap.readings.length);
    const [cp] = await cpAdmin()`select count(*)::int n from public.simulation_sessions where id = ${id}`;
    expect(cp!.n).toBe(0);
    await m.sim.controlSimulation(H.admin as never, id, "stop");
  });

  it("the offline sweep opens DEVICE_OFFLINE in the device's household database", async () => {
    const prov = await m.devices.provisionDevice(eng, "Quiet");
    const H = await household("dm-quiet");
    await m.households.pairDevice(H.admin, H.hid, prov.pairingCode);
    const dev = await m.devices.authenticateDevice(deviceReq(prov.deviceId, prov.secret));
    await m.devices.ingestTelemetry(dev, telemetry([1], { boot: "q1" }));
    await cpAdmin()`update public.devices set last_seen_at = now() - interval '10 minutes' where id = ${prov.deviceId}`;
    expect(await m.devices.sweepOffline()).toBeGreaterThanOrEqual(1);
    const [a] = await inTenant(H.hid, H.db, (tx) => tx`select type::text from public.alert_events where device_id = ${prov.deviceId} and status = 'active'`);
    expect(a!.type).toBe("DEVICE_OFFLINE");
  });
});
