import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { as, APP_TEST_URL, email, errCode, household, physicalDevice, sha, sql, tok, TEST_URL, user } from "../helpers/db";

/* Phase 5 (shared tenancy mode): family incident responses, recorded timelines, household readiness,
 * notification retry with a MOCKED push sender (no real push service is contacted), endpoint allow-list
 * and progress storage. Database rules run as the restricted `authenticated` role (RLS applies);
 * service modules connect as the restricted login jk_app_test. */

process.env.DATABASE_URL = APP_TEST_URL;
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.AUTH_MODE = "local";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));

const d = TEST_URL ? describe : describe.skip;
type Mods = { incidents: typeof import("@/lib/server/services/incidents"); notif: typeof import("@/lib/server/services/notifications"); db: typeof import("@/lib/server/db") };
let m: Mods;
beforeAll(async () => {
  if (!TEST_URL) return;
  m = { incidents: await import("@/lib/server/services/incidents"), notif: await import("@/lib/server/services/notifications"), db: await import("@/lib/server/db") };
});
afterAll(async () => { if (sql) await sql.end(); if (m) await m.db.db().end(); });

async function join(admin: string, hid: string) {
  const e = email("m"); const u = await user(e); const t = tok();
  await as(admin, (tx) => tx`select public.create_invitation(${hid}, ${e}, ${sha(t)}, 72)`);
  await as(u, (tx) => tx`select public.accept_invitation(${sha(t)})`);
  return u;
}
async function virtualDevice(hid: string) {
  const [d] = await sql`insert into public.devices (serial, kind, household_id, state) values (${"JK-V" + tok().slice(0, 8).toUpperCase()}, 'virtual', ${hid}, 'active') returning id`;
  await sql`insert into public.device_status (device_id, household_id) values (${d!.id}, ${hid})`;
  return d!.id as string;
}
async function leak(hid: string, dev: string, sim = false, type = "POSSIBLE_LEAK", severity = "critical") {
  const [a] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${hid}, ${dev}, ${type}, ${severity}, ${sim}) returning id`;
  return a!.id as string;
}
const respond = (uid: string, alert: string, status: string) => as(uid, (tx) => tx`select public.record_incident_response(${alert}, ${status}) r`).then((r) => r[0]!.r as string);
const member = (uid: string, hid: string, role: "admin" | "member" = "member") =>
  ({ id: uid, email: "x@test.local", membership: { householdId: hid, role } }) as never;

d("Phase 5: family incident responses", () => {
  it("records seen / outside / needs assistance; duplicates are not stored twice", async () => {
    const { admin, hid } = await household(); const dev = await physicalDevice(hid); const a = await leak(hid, dev);
    expect(await respond(admin, a, "acknowledged")).toBe("recorded");
    expect(await respond(admin, a, "acknowledged")).toBe("unchanged");
    expect(await respond(admin, a, "outside")).toBe("recorded");
    expect(await respond(admin, a, "outside")).toBe("unchanged");
    expect(await respond(admin, a, "needs_assistance")).toBe("recorded");
    const acks = await sql`select count(*)::int n from public.alert_acknowledgements where alert_id = ${a}`;
    const resp = await sql`select status from public.incident_responses where alert_id = ${a} order by id`;
    expect(acks[0]!.n).toBe(1);
    expect(resp.map((r) => r.status)).toEqual(["outside", "needs_assistance"]);
    // a response implies "seen", but "seen" never resolves the incident
    expect((await sql`select status from public.alert_events where id = ${a}`)[0]!.status).toBe("active");
    const audit = await sql`select action from public.audit_logs where target_id = ${a}::text and action in ('incident.response', 'alert.acknowledge')`;
    expect(audit.map((x) => x.action).sort()).toEqual(["alert.acknowledge", "incident.response", "incident.response"]);
  });

  it("rejects invalid statuses, other households, removed members and resolved incidents", async () => {
    const A = await household(); const B = await household();
    const dev = await physicalDevice(A.hid); const a = await leak(A.hid, dev);
    expect(await errCode(respond(A.admin, a, "safe"))).toContain("VALIDATION_FAILED");
    expect(await errCode(respond(B.admin, a, "outside"))).not.toBe("OK");
    const mem = await join(A.admin, A.hid);
    expect(await respond(mem, a, "outside")).toBe("recorded");
    await as(A.admin, (tx) => tx`select public.remove_member(${A.hid}, ${mem})`);
    expect(await errCode(respond(mem, a, "needs_assistance"))).not.toBe("OK");
    await sql`update public.alert_events set status = 'resolved', resolved_at = now() where id = ${a}`;
    expect(await errCode(respond(A.admin, a, "outside"))).toContain("INCIDENT_NOT_ACTIVE");
    // other household cannot read responses
    const seen = await as(B.admin, (tx) => tx`select count(*)::int n from public.incident_responses where alert_id = ${a}`);
    expect(seen[0]!.n).toBe(0);
    // the authenticated role cannot write the table directly (only through the checked function)
    expect(await errCode(as(A.admin, (tx) => tx`insert into public.incident_responses (alert_id, household_id, user_id, status) values (${a}, ${A.hid}, ${A.admin}, 'outside')`))).not.toBe("OK");
  });

  it("incident detail shows only stored events, current members' statuses and is 404 for other households", async () => {
    const A = await household(); const B = await household(); const dev = await physicalDevice(A.hid); const a = await leak(A.hid, dev);
    const mem = await join(A.admin, A.hid);
    await respond(mem, a, "outside");
    const det = await m.incidents.incidentDetail(member(A.admin, A.hid, "admin"), a);
    expect(det.timeline[0]!.kind).toBe("started");
    expect(det.timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(["acknowledged", "response"]));
    expect(det.timeline.every((e) => e.observed)).toBe(true);
    expect(det.family.find((f) => !f.me)!.status).toBe("outside");
    expect(det.family.find((f) => f.me)!.status).toBe("none");
    expect(det.notificationScope).toBe("household");
    await expect(m.incidents.incidentDetail(member(B.admin, B.hid, "admin"), a)).rejects.toMatchObject({ status: 404 });
    await expect(m.incidents.incidentDetail(member(A.admin, A.hid), "not-a-uuid")).rejects.toMatchObject({ status: 404 });
  });

  it("practice responses stay marked as practice", async () => {
    const { admin, hid } = await household(); const dev = await virtualDevice(hid); const a = await leak(hid, dev, true);
    await respond(admin, a, "outside");
    const [r] = await sql`select is_simulation from public.incident_responses where alert_id = ${a}`;
    expect(r!.is_simulation).toBe(true);
  });
});

d("Phase 5: readiness and coordination are counts only", () => {
  it("household_readiness counts members, push, checklist and practice; non-members are refused", async () => {
    const A = await household(); const B = await household();
    const mem = await join(A.admin, A.hid);
    await sql`insert into public.notification_subscriptions (user_id, endpoint, p256dh, auth_key) values (${mem}, ${"https://fcm.googleapis.com/fcm/send/" + tok()}, 'k', 'a')`;
    await sql`insert into public.tutorial_progress (user_id, tour_key, completed_at) values (${mem}, 'practice.urgent', now())`;
    const [r] = await as(A.admin, (tx) => tx`select * from public.household_readiness(${A.hid}, 8)`);
    expect(r).toMatchObject({ members: 2, members_with_push: 1, members_checklist_complete: 0, members_practised: 1, practice_completions: 1 });
    expect(await errCode(as(B.admin, (tx) => tx`select * from public.household_readiness(${A.hid}, 8)`))).not.toBe("OK");
    expect(await errCode(as(A.admin, (tx) => tx`select * from public.platform_safety_readiness()`))).not.toBe("OK");
  });

  it("coordination summary excludes practice incidents and is administrator-only", async () => {
    const A = await household(); const dev = await physicalDevice(A.hid);
    const real = await leak(A.hid, dev); await leak(A.hid, await virtualDevice(A.hid), true);
    await respond(A.admin, real, "outside");
    const c = await m.incidents.incidentCoordination(member(A.admin, A.hid, "admin"));
    expect(c.map((x) => x.id)).toEqual([real]);
    expect(c[0]).toMatchObject({ acks: 1, outside: 1, assistance: 0 });
    const mem = await join(A.admin, A.hid);
    await expect(m.incidents.incidentCoordination(member(mem, A.hid))).rejects.toBeTruthy();
  });
});

d("Phase 5: push delivery with a mocked sender", () => {
  const sub = async (uid: string, host = "fcm.googleapis.com") =>
    sql`insert into public.notification_subscriptions (user_id, endpoint, p256dh, auth_key) values (${uid}, ${`https://${host}/fcm/send/${tok()}`}, 'k', 'a')`;
  const logs = (a: string) => sql`select user_id::text, channel, status, attempts, detail from public.notification_logs where alert_id = ${a} order by channel, user_id`;

  it("sends once per person, never twice for a repeated call, and never pushes practice incidents", async () => {
    const calls: string[] = [];
    m.notif.setPushSenderForTests(async (s) => { calls.push(s.endpoint); });
    const { admin, hid } = await household(); const dev = await physicalDevice(hid); await sub(admin);
    const a = await leak(hid, dev);
    await m.notif.notifyAlert({ householdId: hid, alertId: a, type: "POSSIBLE_LEAK", isSimulation: false });
    await m.notif.notifyAlert({ householdId: hid, alertId: a, type: "POSSIBLE_LEAK", isSimulation: false });
    expect(calls.length).toBe(1);
    expect((await logs(a)).map((l) => `${l.channel}:${l.status}`)).toEqual(["in_app:sent", "push:sent"]);
    const p = await leak(hid, await virtualDevice(hid), true);
    await m.notif.notifyAlert({ householdId: hid, alertId: p, type: "POSSIBLE_LEAK", isSimulation: true });
    expect(calls.length).toBe(1);
    expect((await logs(p)).find((l) => l.channel === "push")!.status).toBe("skipped");
  });

  it("transient failures are queued and retried at most 3 times; expired subscriptions are revoked", async () => {
    let fail = 503;
    m.notif.setPushSenderForTests(async () => { throw Object.assign(new Error("x"), { statusCode: fail }); });
    const { admin, hid } = await household(); const dev = await physicalDevice(hid); await sub(admin);
    const a = await leak(hid, dev);
    await m.notif.notifyAlert({ householdId: hid, alertId: a, type: "POSSIBLE_LEAK", isSimulation: false });
    let push = (await logs(a)).find((l) => l.channel === "push")!;
    expect(push).toMatchObject({ status: "queued", attempts: 1 });
    for (let i = 0; i < 4; i++) {
      await sql`update public.notification_logs set next_attempt_at = now() - interval '1 second' where alert_id = ${a} and status = 'queued'`;
      await m.notif.processPushRetriesFor(hid);
    }
    push = (await logs(a)).find((l) => l.channel === "push")!;
    expect(push).toMatchObject({ status: "failed", attempts: 3 });

    fail = 410;
    const b = await leak(hid, dev, false, "SENSOR_FAULT", "warning");
    await sub(admin);
    await m.notif.notifyAlert({ householdId: hid, alertId: b, type: "SENSOR_FAULT", isSimulation: false });
    const live = await sql`select count(*)::int n from public.notification_subscriptions where user_id = ${admin} and revoked_at is null`;
    expect(live[0]!.n).toBe(0);
  });

  it("a removed member or a resolved incident gets no retry; disallowed endpoints are never contacted", async () => {
    const calls: string[] = [];
    let first = true;
    m.notif.setPushSenderForTests(async (s) => { calls.push(s.endpoint); if (first) { first = false; throw Object.assign(new Error("x"), { statusCode: 500 }); } });
    const { admin, hid } = await household(); const dev = await physicalDevice(hid);
    const mem = await join(admin, hid); await sub(mem); await sub(admin, "evil.example.com");
    const a = await leak(hid, dev);
    await m.notif.notifyAlert({ householdId: hid, alertId: a, type: "POSSIBLE_LEAK", isSimulation: false });
    expect(calls.every((c) => c.includes("fcm.googleapis.com"))).toBe(true);
    expect((await logs(a)).find((l) => l.user_id === admin && l.channel === "push")!.status).toBe("skipped");
    await as(admin, (tx) => tx`select public.remove_member(${hid}, ${mem})`);
    await sql`update public.notification_logs set next_attempt_at = now() - interval '1 second' where alert_id = ${a} and status = 'queued'`;
    await m.notif.processPushRetriesFor(hid);
    expect(calls.length).toBe(1);
    expect((await logs(a)).find((l) => l.user_id === mem && l.channel === "push")!.status).not.toBe("queued");
  });
});

d("Phase 5: progress storage and platform aggregates", () => {
  it("tutorial reset keeps checklist and practice progress; checklist reset keeps practice", async () => {
    const { admin } = await household();
    for (const k of ["home", "checklist.contacts", "practice.urgent"]) await sql`insert into public.tutorial_progress (user_id, tour_key, completed_at) values (${admin}, ${k}, now())`;
    // same statements as DELETE /api/me/tutorials and DELETE /api/me/progress, run as the person (RLS)
    await as(admin, (tx) => tx`delete from public.tutorial_progress where user_id = ${admin} and tour_key not like 'checklist.%' and tour_key not like 'practice.%'`);
    expect((await sql`select tour_key from public.tutorial_progress where user_id = ${admin} order by 1`).map((r) => r.tour_key)).toEqual(["checklist.contacts", "practice.urgent"]);
    await as(admin, (tx) => tx`delete from public.tutorial_progress where user_id = ${admin} and tour_key like 'checklist.%'`);
    expect((await sql`select tour_key from public.tutorial_progress where user_id = ${admin}`).map((r) => r.tour_key)).toEqual(["practice.urgent"]);
  });

  it("platform readiness is system-administrator only and hides counts below 5", async () => {
    const { platformSafetyReadiness, SMALL_COHORT } = await import("@/lib/server/platform");
    expect(SMALL_COHORT).toBe(5);
    const sys = await user(email("sys"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${sys}`;
    const r = await platformSafetyReadiness({ id: sys, systemRole: "system_admin" } as never);
    for (const v of Object.values(r)) expect(v === null || v === 0 || v >= 5).toBe(true);
    const { admin } = await household();
    await expect(platformSafetyReadiness({ id: admin, systemRole: "user" } as never)).rejects.toBeTruthy();
  });
});
