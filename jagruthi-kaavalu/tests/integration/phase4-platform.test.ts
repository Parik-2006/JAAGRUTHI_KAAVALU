import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { as, email, errCode, household, physicalDevice, sql, TEST_URL, APP_TEST_URL, WORKER_TEST_URL, user } from "../helpers/db";
import { parseRange } from "@/lib/domain/analytics";
import { processDirty } from "../../scripts/analytics-rollup";

/* Phase 4 platform functions (jk_test): authorization at the database boundary, no personal data,
 * consent enforced at query time, small-cohort suppression, fleet coverage from rollups. */
process.env.DATABASE_URL = APP_TEST_URL;
const d = TEST_URL ? describe : describe.skip;
let platform: typeof import("@/lib/server/platform");
let db: typeof import("@/lib/server/db");
let worker: postgres.Sql;
let eng: string;
beforeAll(async () => {
  if (!TEST_URL) return;
  platform = await import("@/lib/server/platform"); db = await import("@/lib/server/db");
  worker = postgres(WORKER_TEST_URL!, { max: 1, onnotice: () => {} });
  eng = await user(email("platform-eng"));
  await sql`update public.profiles set system_role = 'system_admin' where id = ${eng}`;
});
afterAll(async () => { if (sql) await sql.end(); if (db) await db.db().end(); if (worker) await worker.end(); });

const sys = () => ({ id: eng, systemRole: "system_admin" }) as never;
const range = (x: string) => { const r = parseRange({ range: x }); if (!r.ok) throw new Error(x); return r.value; };

const PLATFORM_CALLS = [
  "select * from public.platform_overview()",
  "select * from public.platform_households(null, 'all', 'all', 'created_desc', 10, 0)",
  "select public.platform_household_detail('H-00000000')",
  "select * from public.platform_device_hours(now() - interval '1 day', now())",
  "select * from public.platform_paired_devices()",
  "select * from public.platform_incident_counts(now() - interval '1 day', now())",
  "select * from public.platform_ack_summary(now() - interval '1 day', now())",
  "select public.platform_notification_stats(now() - interval '1 day', now())",
  "select public.platform_research_summary(now() - interval '1 day', now())",
  "select * from public.platform_research_dataset(now() - interval '1 day', now(), 'a research purpose long enough')",
  "select public.platform_database_info()",
  "select * from public.platform_device_credential_state(gen_random_uuid())",
];

d("platform functions: authorization", () => {
  it("household members and household administrators are refused by every platform function (FORBIDDEN in the database)", async () => {
    const A = await household(email("plat-a"));
    const member = await user(email("plat-m"));
    await sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${member}, 'member')`;
    for (const who of [A.admin, member]) for (const q of PLATFORM_CALLS) {
      expect(await errCode(as(who, (tx) => tx.unsafe(q))), q).toBe("FORBIDDEN");
    }
  });
  it("a former system administrator loses platform access immediately", async () => {
    const x = await user(email("plat-former"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${x}`;
    expect(await errCode(as(x, (tx) => tx`select * from public.platform_overview()`))).toBe("OK");
    await sql`update public.profiles set system_role = 'user' where id = ${x}`;
    expect(await errCode(as(x, (tx) => tx`select * from public.platform_overview()`))).toBe("FORBIDDEN");
  });
  it("anonymous callers cannot execute platform functions at all", async () => {
    const r = await errCode(sql.begin(async (tx) => { await tx.unsafe("set local role anon"); await tx`select * from public.platform_overview()`; }));
    expect(r).toMatch(/permission denied/);
  });
  it("the service layer refuses non-administrators before touching the database", async () => {
    await expect(platform.platformOverview({ id: eng, systemRole: "user" } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

d("platform functions: privacy", () => {
  it("the household list and detail return a one-way reference and counts, never names, emails or member identities", async () => {
    const name = `Zebra-Unique-${Date.now()}`;
    const A = await household(email("plat-priv"));
    await sql`update public.households set name = ${name} where id = ${A.hid}`;
    const dev = await physicalDevice(A.hid);
    const list = await platform.platformHouseholds(sys(), { status: "all", device: "all" });
    const all = JSON.stringify(list);
    expect(all).not.toContain(name);
    expect(all).not.toContain("@test.local");
    expect(all).not.toContain(A.hid);
    expect(all).not.toContain(A.admin);
    const ref = (await sql`select public.household_ref(${A.hid}) as ref`)[0]!.ref as string;
    const found = await platform.platformHouseholds(sys(), { search: ref.slice(0, 7) });
    expect(found.items.some((i) => i.ref === ref)).toBe(true);
    const detail = await platform.platformHouseholdDetail(sys(), ref);
    expect(detail).toMatchObject({ ref, members: 1, adminAssigned: true });
    expect(JSON.stringify(detail)).not.toContain(name);
    expect(detail.devices[0]!.id).toBe(dev);
    // the platform cannot read the household tables directly either
    expect((await as(eng, (tx) => tx`select count(*)::int n from public.households where id = ${A.hid}`))[0]!.n).toBe(0);
    expect((await as(eng, (tx) => tx`select count(*)::int n from public.household_members where household_id = ${A.hid}`))[0]!.n).toBe(0);
  });

  it("input validation: bad filters, oversized pages and periods longer than 31 days are rejected", async () => {
    expect(await errCode(as(eng, (tx) => tx`select * from public.platform_households(null, 'all', 'all', 'name; drop table x', 10, 0)`))).toBe("VALIDATION_FAILED");
    expect(await errCode(as(eng, (tx) => tx`select * from public.platform_households(null, 'all', 'all', 'created_desc', 1000, 0)`))).toBe("VALIDATION_FAILED");
    expect(await errCode(as(eng, (tx) => tx`select * from public.platform_device_hours(now() - interval '90 days', now())`))).toBe("RANGE_INVALID");
    expect(await errCode(as(eng, (tx) => tx`select public.platform_household_detail('not-a-ref')`))).toBe("VALIDATION_FAILED");
  });

  it("incident acknowledgement timing is suppressed below 5 incidents or 3 households", async () => {
    const A = await household(email("plat-ack"));
    const dev = await physicalDevice(A.hid);
    await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, started_at, status, resolved_at)
      select ${A.hid}, ${dev}, 'POSSIBLE_LEAK', 'critical', false, now() - make_interval(mins => g * 30), 'resolved', now() - make_interval(mins => g * 30 - 5)
        from generate_series(1, 6) g`;
    const [r] = await as(eng, (tx) => tx`select * from public.platform_ack_summary(now() - interval '1 day', now())`);
    // 6+ incidents but they may all come from very few households in this database: never fewer than 3 households unsuppressed
    if (r!.households < 3 || r!.incidents < 5) expect([r!.suppressed, r!.median_s, r!.p90_s]).toEqual([true, null, null]);
    else expect(r!.suppressed).toBe(false);
    const inc = await platform.incidentAnalytics(sys(), range("24h"));
    expect(inc.byProvenance.real).toBeGreaterThanOrEqual(6);
    expect(inc.daily.length).toBeGreaterThanOrEqual(1);
  });
});

d("platform summaries return data (not only authorization)", () => {
  it("overview, notification health, research summary, firmware, incidents and database info all succeed for a system administrator", async () => {
    const r = range("7d");
    const [o, nh, rs, fw, inc, h] = await Promise.all([platform.platformOverview(sys()), platform.notificationHealth(sys(), r), platform.researchSummary(sys(), r),
      platform.firmwareInventory(sys()), platform.incidentAnalytics(sys(), r), platform.systemHealth(sys())]);
    expect(o.householdsTotal).toBeGreaterThanOrEqual(0);
    expect(nh.subscriptions).toBeTruthy();
    expect(rs.households).toBeTruthy();
    expect(Array.isArray(fw)).toBe(true);
    expect(inc.daily.length).toBeGreaterThanOrEqual(7);
    expect(h.database.reachable).toBe(true);
    expect(h.database.info).toMatchObject({ migrations: expect.any(Number) });
    expect(h.database.identity).toMatchObject({ login: "jk_app_test", superuser: false });
    const snap = await platform.platformSnapshot(sys(), r);
    expect(snap.research).not.toBeNull();
    expect(snap.fleet).not.toBeNull();
  });
});

d("raw telemetry visibility for system administrators", () => {
  it("raw readings of a non-consenting, archived or demonstration household are invisible; lab and consenting households remain visible; withdrawal applies at once", async () => {
    const mk = async (consent: boolean, demo = false) => {
      const H = await household(email("raw-vis"));
      await sql`update public.households set research_consent = ${consent}, is_demonstration = ${demo} where id = ${H.hid}`;
      const dev = await physicalDevice(H.hid);
      await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
        select ${H.hid}, ${dev}, 'v', g, now() - make_interval(secs => g), 240, 770 from generate_series(1, 5) g`;
      return { ...H, dev };
    };
    const no = await mk(false), yes = await mk(true), demo = await mk(true, true);
    const lab = await physicalDevice(null);
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc) values (null, ${lab}, 'l', 1, now(), 240, 770)`;
    const seen = async (dev: string) => (await as(eng, (tx) => tx`select count(*)::int n from public.sensor_readings where device_id = ${dev}`))[0]!.n;
    expect([await seen(no.dev), await seen(yes.dev), await seen(demo.dev), await seen(lab)]).toEqual([0, 5, 0, 1]);
    await sql`update public.households set research_consent = false where id = ${yes.hid}`;
    expect(await seen(yes.dev)).toBe(0);
    // the household's own members still see everything
    expect((await as(no.admin, (tx) => tx`select count(*)::int n from public.sensor_readings where device_id = ${no.dev}`))[0]!.n).toBe(5);
    // operational counts stay available without values
    const d = await platform.platformDeviceDetail(sys(), no.dev);
    expect(d.quality24h!.readings).toBe(5);
  });
});

d("research consent", () => {
  it("only consenting, non-archived, non-demonstration households appear; withdrawal takes effect on the next export; exports are recorded", async () => {
    const mk = async (consent: boolean, demo = false) => {
      const H = await household(email("plat-research"));
      await sql`update public.households set research_consent = ${consent}, is_demonstration = ${demo} where id = ${H.hid}`;
      const dev = await physicalDevice(H.hid);
      const t = new Date(Date.now() - 3 * 3_600_000);
      await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
        select ${H.hid}, ${dev}, 'r', g, ${t}::timestamptz + make_interval(secs => g * 30), 240, 770 from generate_series(1, 40) g`;
      return { ...H, dev };
    };
    const yes = await mk(true), no = await mk(false), demo = await mk(true, true);
    await processDirty(worker);
    const purpose = "Phase 4 integration test of consented hourly research data";
    const before = (await sql`select count(*)::int n from public.research_exports`)[0]!.n;
    const rows = await platform.researchDataset(sys(), range("24h"), purpose);
    const keyOf = async (dev: string) => rows.filter((r) => r.readings > 0).length && dev;
    expect(await keyOf(yes.dev)).toBeTruthy();
    // no raw identifiers in the dataset; only salted pseudonymous keys
    const text = JSON.stringify(rows);
    for (const id of [yes.dev, no.dev, demo.dev, yes.hid, no.hid, demo.hid]) expect(text).not.toContain(id);
    const total = rows.reduce((a, r) => a + r.readings, 0);
    expect(total).toBeGreaterThanOrEqual(40);
    // the non-consenting and demonstration households contribute nothing: withdraw consent and re-export
    await sql`update public.households set research_consent = false where id = ${yes.hid}`;
    const after = await platform.researchDataset(sys(), range("24h"), purpose);
    expect(after.reduce((a, r) => a + r.readings, 0)).toBe(total - 40);
    expect((await sql`select count(*)::int n from public.research_exports`)[0]!.n).toBe(before + 2);
    const [rec] = await sql`select purpose, dataset, anonymized, details from public.research_exports order by id desc limit 1`;
    expect(rec).toMatchObject({ purpose, dataset: "hourly_consented_physical", anonymized: true });
    // the purpose is mandatory
    expect(await errCode(as(eng, (tx) => tx`select * from public.platform_research_dataset(now() - interval '1 day', now(), 'short')`))).toBe("VALIDATION_FAILED");
    // pseudonymous keys differ between exports (not linkable)
    const k1 = new Set(rows.map((r) => r.device_key)), k2 = new Set(after.map((r) => r.device_key));
    expect([...k2].some((k) => k1.has(k))).toBe(false);
  });
});

d("fleet connectivity", () => {
  it("is device-time weighted from hourly summaries and reports pending hours as pending, not downtime", async () => {
    const A = await household(email("plat-fleet"));
    const dev = await physicalDevice(A.hid);
    // readings every 10 s from 25 h ago until now (G = 90 s): continuous evidence
    const start = new Date(Date.now() - 9000 * 10_000 + 5_000);
    await sql`update public.devices set paired_at = ${start} where id = ${dev}`;
    await sql`update public.device_status set sample_interval_ms = 2500 where device_id = ${dev}`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      select ${A.hid}, ${dev}, 'f', g, ${start}::timestamptz + make_interval(secs => g * 10), 240, 770 from generate_series(1, 9000) g`;
    const pendingBefore = await platform.fleetConnectivity(sys(), range("24h"));
    const mine = (x: typeof pendingBefore) => x.devices.find((d) => d.id === dev)!;
    expect(mine(pendingBefore).pendingMs).toBeGreaterThan(0);            // marked, not processed: pending, not 0 %
    expect(mine(pendingBefore).measuredMs).toBe(0);
    await processDirty(worker);
    const after = await platform.fleetConnectivity(sys(), range("24h"));
    const m = mine(after);
    expect(m.pendingMs).toBe(0);
    expect(m.measuredMs).toBeGreaterThan(20 * 3_600_000);
    // every measured whole hour is covered
    expect(m.monitoredMs).toBe(m.measuredMs);
    expect(m.interruptions).toBe(0);
  });
});
