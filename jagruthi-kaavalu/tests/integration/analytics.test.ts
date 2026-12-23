import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, email, errCode, household, sql, TEST_URL, APP_TEST_URL, user } from "../helpers/db";

/* Household analytics against PostgreSQL (jk_test), executed as role `authenticated` (RLS on).
 * Expected values are computed by hand in the comments, not by re-running the formulas. */
// Phase 4: the server modules connect as the restricted login jk_app_test (not the superuser).
process.env.DATABASE_URL = APP_TEST_URL;
const d = TEST_URL ? describe : describe.skip;
let svc: typeof import("@/lib/server/analytics/service");
let db: typeof import("@/lib/server/db");
beforeAll(async () => { if (!TEST_URL) return; svc = await import("@/lib/server/analytics/service"); db = await import("@/lib/server/db"); });
afterAll(async () => { if (sql) await sql.end(); if (db) await db.db().end(); });

const S = 1000;
const T0 = new Date(Math.floor((Date.now() - 6 * 3600_000) / 3600_000) * 3600_000);   // a whole hour, 6 h ago
const at = (secs: number) => new Date(T0.getTime() + secs * S);
const range = (fromS: number, toS: number) => ({ preset: "custom" as const, from: at(fromS), to: at(toS), bucket: "15 minutes" as const, bucketMs: 900_000 });
const admin = (id: string, hid: string) => ({ id, membership: { householdId: hid, householdName: "x", role: "admin" as const } }) as never;

async function physical(hid: string, pairedAtS: number) {
  const [dv] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at)
    values (${"JK-AN" + Math.random().toString(36).slice(2, 8).toUpperCase()}, 'physical', ${hid}, 'active', ${at(pairedAtS)}, ${at(320)}) returning id`;
  await sql`insert into public.device_status (device_id, household_id, sample_interval_ms, mq6_threshold, mq2_threshold, mq6_baseline, mq2_baseline)
    values (${dv!.id}, ${hid}, 2500, 339, 1007, 239, 775)`;
  return dv!.id as string;
}
async function reading(hid: string, dev: string, secs: number, mq6: number, ok = true, seq = secs) {
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, temperature_celsius, humidity_percent)
    values (${hid}, ${dev}, 'b', ${seq}, ${at(secs)}, ${mq6}, 700, ${ok}, true, 27.5, 60)`;
}

d("coverage and sensor analytics", () => {
  it("readings at 0/10/20/320 s, 10 s reading invalid, G = 90 s, window [0, 400 s)", async () => {
    const A = await household();
    const dev = await physical(A.hid, -3600);
    await reading(A.hid, dev, 0, 240); await reading(A.hid, dev, 10, 900, false); await reading(A.hid, dev, 20, 250); await reading(A.hid, dev, 320, 260);
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 400));
    const c = r.coverage as Extract<typeof r.coverage, { reason: null }>;
    // connected: 0-10 (10) + 10-20 (10) + 20-110 (90) + 320-400 (80) = 190 s
    expect(c.connectedMs).toBe(190 * S);
    // monitored excludes the invalid 10 s reading's segment (10 s): 180 s
    expect(c.monitoredMs).toBe(180 * S);
    expect(c.totalMs).toBe(400 * S);
    expect(c.connectedPct).toBe(47.5);                 // 190 / 400
    expect(c.monitoredPct).toBe(45);                   // 180 / 400
    expect(c.interruptions).toBe(1);                   // 110..320
    expect(c.longestGapMs).toBe(210 * S);
    // gas statistics use only valid readings: 240, 250, 260 (the invalid 900 is excluded)
    expect(r.sensor.summary!.mq6).toEqual({ min: 240, max: 260, avg: 250 });
    expect(r.sensor.summary!.readings).toBe(4);
    expect(r.sensor.summary!.validGas).toBe(3);
    expect(r.sensor.summary!.latestGas).toMatchObject({ mq6: 260 });
    expect(r.device!.thresholds).toEqual({ mq6: 339, mq2: 1007, mq6Baseline: 239, mq2Baseline: 775 });
    expect(r.device!.serial).toMatch(/…/);                     // redacted
  });

  it("a device paired inside the window is only measured from pairing; leading and trailing gaps count", async () => {
    const A = await household();
    const dev = await physical(A.hid, 100);
    await reading(A.hid, dev, 150, 240);
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 400));
    const c = r.coverage as Extract<typeof r.coverage, { reason: null }>;
    expect(c.totalMs).toBe(300 * S);                   // 100..400
    expect(c.connectedMs).toBe(90 * S);                // 150..240
    expect(c.interruptions).toBe(2);                   // 100..150 and 240..400
    expect(c.longestGapMs).toBe(160 * S);
  });

  it("no readings: 0 % monitored with an honest denominator, and empty buckets are gaps (null), not zeros", async () => {
    const A = await household();
    await physical(A.hid, -3600);
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800));
    const c = r.coverage as Extract<typeof r.coverage, { reason: null }>;
    expect(c.monitoredPct).toBe(0);
    expect(c.interruptions).toBe(1);
    expect(r.sensor.buckets.length).toBe(2);           // two 15-minute buckets in 30 minutes
    expect(r.sensor.buckets.every((b) => b.n === 0 && b.mq6Max === null)).toBe(true);
    // empty buckets keep their own start time (regression: they once came back as the epoch)
    expect(r.sensor.buckets.map((b) => b.at)).toEqual([at(0).toISOString(), at(900).toISOString()]);
    expect(r.sensor.summary!.latestGas).toBeNull();
  });

  it("a reading's coverage is split at IST midnight between the two days", async () => {
    const A = await household();
    const dev = await physical(A.hid, -2 * 86400);
    const DAY = 86_400_000, IST = 19_800_000;
    const midnight = Math.floor((T0.getTime() + IST) / DAY) * DAY - IST;        // IST midnight at or before T0
    const m = (midnight - T0.getTime()) / 1000;                                 // seconds relative to T0 (<= 0)
    await reading(A.hid, dev, m - 30, 240, true, 1);                                  // covers [m-30, m+60) with G = 90 s
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(m - 60, m + 120));
    const c = r.coverage as Extract<typeof r.coverage, { reason: null }>;
    expect(c.daily.map((d) => [d.totalMs / S, d.connectedMs / S])).toEqual([[60, 30], [120, 60]]);
    expect(c.connectedMs).toBe(90 * S);
    expect(c.interruptions).toBe(2);                                            // [m-60, m-30) and [m+60, m+120)
    expect(c.gapMs).toBe(90 * S);
  });

  it("buckets keep peaks: max/min per 15-minute bucket", async () => {
    const A = await household();
    const dev = await physical(A.hid, -3600);
    await reading(A.hid, dev, 60, 240); await reading(A.hid, dev, 120, 600); await reading(A.hid, dev, 1000, 250);
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800));
    expect(r.sensor.buckets.map((b) => [b.n, b.mq6Max, b.mq6Min])).toEqual([[2, 600, 240], [1, 250, 250]]);
    expect(r.sensor.buckets.map((b) => b.at)).toEqual([at(0).toISOString(), at(900).toISOString()]);
  });

  it("practice data is never mixed into physical analytics, and practice has no availability figure", async () => {
    const A = await household();
    await physical(A.hid, -3600);
    const [v] = await as(A.admin, (tx) => tx`select public.create_virtual_device(${A.hid}) as id`);
    const [s] = await sql`insert into public.simulation_sessions (household_id, device_id, mode, scenario, created_by) values (${A.hid}, ${v!.id}, 'practice', 'normal_ambient', ${A.admin}) returning id`;
    await sql`insert into public.simulation_readings (session_id, device_id, step, sampled_at, mq6_adc, mq2_adc, data_source) values (${s!.id}, ${v!.id}, 1, ${at(30)}, 999, 999, 'SIMULATED')`;
    const real = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800));
    expect(real.source).toBe("physical");
    expect(real.sensor.summary!.readings).toBe(0);
    const practice = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800), "practice");
    expect(practice.sensor.summary!.mq6.max).toBe(999);
    expect(practice.coverage).toEqual({ reason: "practice" });
  });
});

d("alerts, acknowledgements, notifications", () => {
  it("counts incidents by provenance; acknowledgement timing only for real incidents", async () => {
    const A = await household();
    const dev = await physical(A.hid, -3600);
    const m1 = await user(email("an1")); const m2 = await user(email("an2"));
    await sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${m1}, 'member'), (${A.hid}, ${m2}, 'member')`;
    const [leak] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
      values (${A.hid}, ${dev}, 'POSSIBLE_LEAK', 'critical', false, 'resolved', ${at(100)}, ${at(400)}) returning id`;
    await sql`insert into public.alert_acknowledgements (alert_id, user_id, acknowledged_at) values (${leak!.id}, ${m1}, ${at(160)}), (${leak!.id}, ${m2}, ${at(200)})`;
    await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, started_at) values (${A.hid}, ${dev}, 'DEVICE_OFFLINE', 'warning', false, ${at(500)})`;
    await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at, details)
      values (${A.hid}, ${dev}, 'POSSIBLE_LEAK', 'critical', false, 'resolved', ${at(600)}, ${at(700)}, ${sql.json({ software_simulation: true })})`;
    const [v] = await as(A.admin, (tx) => tx`select public.create_virtual_device(${A.hid}) as id`);
    const [p] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, started_at) values (${A.hid}, ${v!.id}, 'POSSIBLE_LEAK', 'critical', true, ${at(800)}) returning id`;
    await sql`insert into public.alert_acknowledgements (alert_id, user_id, acknowledged_at) values (${p!.id}, ${A.admin}, ${at(800)})`;
    // notifications for the real leak: accepted, failed, skipped(no subscription); practice log excluded
    await sql`insert into public.notification_logs (household_id, user_id, alert_id, channel, status, detail) values
      (${A.hid}, ${A.admin}, ${leak!.id}, 'push', 'sent', null), (${A.hid}, ${m1}, ${leak!.id}, 'push', 'failed', 'provider 410'),
      (${A.hid}, ${m2}, ${leak!.id}, 'push', 'skipped', 'no subscription'), (${A.hid}, ${A.admin}, ${p!.id}, 'push', 'sent', null)`;

    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800));
    expect(r.alerts.total).toBe(2);                                    // leak + offline (real only)
    expect(r.alerts.other).toEqual({ real: 2, testMode: 1, practice: 1 });
    expect(r.alerts.active).toBe(1);
    expect(r.alerts.bySeverity).toEqual({ critical: 1, warning: 1, info: 0 });
    expect(r.alerts.duration).toMatchObject({ n: 1, medianMs: 300 * S });   // 100 -> 400 s
    // first acknowledgement 60 s after the leak started; the offline alert is unacknowledged
    expect(r.alerts.ack).toMatchObject({ n: 2, acknowledged: 1, unacknowledged: 1, medianMs: 60 * S, maxMs: 60 * S });
    expect(r.notifications.push).toMatchObject({ accepted: 1, failed: 1, skipped: 1, attempts: 2, acceptedPct: 50 });
    expect(r.notifications.reasons).toEqual(expect.arrayContaining([{ reason: "provider_error", n: 1 }, { reason: "no_subscription", n: 1 }]));
    expect(r.notifications.readiness.map((x) => x.subscriptions)).toEqual([0, 0, 0]);
    // practice statistics: no acknowledgement timing (auto-acknowledged runs would look instant)
    const pr = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 1800), "practice");
    expect(pr.alerts.total).toBe(1);
    expect(pr.alerts.ack).toBeNull();
  });

  it("no alerts: no acknowledgement data rather than zero seconds", async () => {
    const A = await household();
    const r = await svc.householdAnalytics(admin(A.admin, A.hid), range(0, 600));
    expect(r.alerts.ack).toMatchObject({ n: 0, acknowledged: 0, medianMs: null, meanMs: null });
    expect(r.notifications.push.acceptedPct).toBeNull();
    expect(r.coverage).toEqual({ reason: "no_device" });
  });
});

d("isolation and roles", () => {
  it("another household's administrator sees none of A's data, and readiness is administrator-only", async () => {
    const A = await household(); const B = await household();
    const dev = await physical(A.hid, -3600);
    await reading(A.hid, dev, 10, 240);
    // B's analytics are computed from B's membership; A's readings are invisible under RLS
    const rb = await svc.householdAnalytics(admin(B.admin, B.hid), range(0, 600));
    expect(rb.sensor.summary).toBeNull();
    expect((await as(B.admin, (tx) => tx`select count(*)::int n from public.sensor_readings where device_id = ${dev}`))[0]!.n).toBe(0);
    expect(await errCode(as(B.admin, (tx) => tx`select * from public.household_notification_readiness(${A.hid})`))).toBe("FORBIDDEN");
    const m = await user(email("ro"));
    await sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${m}, 'member')`;
    expect(await errCode(as(m, (tx) => tx`select * from public.household_notification_readiness(${A.hid})`))).toBe("FORBIDDEN");
    expect(await errCode(as(m, (tx) => tx`select count(*) from public.notification_subscriptions`))).toMatch(/permission denied/);
  });

  it("activity is keyset-paginated and filtered by category", async () => {
    const A = await household();
    for (let i = 0; i < 35; i++) await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome) values (${A.admin}, 'user', ${A.hid}, 'invitation.create', 'ok')`;
    await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome) values (${A.admin}, 'user', ${A.hid}, 'member.remove', 'rejected')`;
    await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action) values (${A.admin}, 'user', ${A.hid}, 'auth.password_changed')`;
    const p1 = await svc.householdActivity(admin(A.admin, A.hid), "all", null);
    expect(p1.items.length).toBe(30);
    const p2 = await svc.householdActivity(admin(A.admin, A.hid), "all", p1.next);
    const all = [...p1.items, ...p2.items];
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length);          // no duplicates across pages
    expect(all.some((x) => x.action.startsWith("auth."))).toBe(false);     // account events never shown
    expect(p2.next).toBeNull();
    const sec = await svc.householdActivity(admin(A.admin, A.hid), "security", null);
    expect(sec.items.map((x) => x.outcome)).toContain("rejected");
    expect(sec.items.every((x) => x.action !== "invitation.create")).toBe(true);
  });
});
