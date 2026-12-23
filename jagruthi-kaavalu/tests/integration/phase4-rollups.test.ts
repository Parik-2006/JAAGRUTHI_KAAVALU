import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { as, email, household, physicalDevice, sql, TEST_URL, APP_TEST_URL, WORKER_TEST_URL, user } from "../helpers/db";
import { parseRange, istDate } from "@/lib/domain/analytics";
import { backfill, processDirty, retention, validate } from "../../scripts/analytics-rollup";

/* Phase 4 hourly rollups against PostgreSQL (jk_test).
 *  - the worker runs through the restricted jk_worker_test login (role jk_maintenance);
 *  - the analytics service runs through jk_app_test (role authenticated, RLS on);
 *  - fixtures are written with the superuser connection (`sql`), which fires the same trigger
 *    as device ingestion.
 * Expected values for single hours are computed by hand; the period-level check compares the
 * hybrid path with the Phase 3 raw reference path (ANALYTICS_ROLLUPS=off) on the same data. */
process.env.DATABASE_URL = APP_TEST_URL;
const d = TEST_URL ? describe : describe.skip;
let svc: typeof import("@/lib/server/analytics/service");
let db: typeof import("@/lib/server/db");
let worker: postgres.Sql;
beforeAll(async () => {
  if (!TEST_URL) return;
  svc = await import("@/lib/server/analytics/service"); db = await import("@/lib/server/db");
  worker = postgres(WORKER_TEST_URL!, { max: 2, onnotice: () => {} });
});
afterAll(async () => { if (sql) await sql.end(); if (db) await db.db().end(); if (worker) await worker.end(); });

const HOUR = 3_600_000;
/** An IST hour boundary `daysAgo` days back (IST hours start at :30 UTC). */
const istHour = (daysAgo: number, hourIst: number) => {
  const date = istDate(new Date(Date.now() - daysAgo * 86_400_000));
  return new Date(Date.parse(`${date}T00:00:00+05:30`) + hourIst * HOUR);
};
type R = { at: Date; mq6?: number; mq2?: number; v6?: boolean; v2?: boolean; dht?: boolean; t?: number | null; h?: number | null; src?: string; hid?: string };
let seq = 0;
async function insert(hid: string, dev: string, rows: R[], conn: postgres.Sql | postgres.TransactionSql = sql) {
  for (const r of rows) {
    await conn`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, dht22_valid, temperature_celsius, humidity_percent, data_source)
      values (${r.hid ?? hid}, ${dev}, 'b', ${seq++}, ${r.at}, ${r.mq6 ?? 240}, ${r.mq2 ?? 770}, ${r.v6 ?? true}, ${r.v2 ?? true}, ${r.dht ?? true}, ${r.t === undefined ? 25 : r.t}, ${r.h === undefined ? 50 : r.h}, ${r.src ?? "REAL"})`;
  }
}
async function setup(intervalMs = 2500, pairedAt = new Date(Date.now() - 20 * 86_400_000)) {
  const A = await household(email("rollup"));
  const dev = await physicalDevice(A.hid);
  await sql`update public.devices set paired_at = ${pairedAt}, last_seen_at = now() where id = ${dev}`;
  await sql`update public.device_status set sample_interval_ms = ${intervalMs}, mq6_valid = true, mq2_valid = true where device_id = ${dev}`;
  return { ...A, dev };
}
const hourRow = async (dev: string, at: Date) => (await sql`select * from public.sensor_hourly where device_id = ${dev} and hour_start = ${at}`)[0];
const isDirty = async (dev: string, at: Date) => (await sql`select 1 from public.sensor_hourly_dirty where device_id = ${dev} and hour_start = ${at}`).length === 1;

d("hourly rollup worker", () => {
  it("summarises one hour exactly: true min/max, sums and counts, invalid readings excluded, missing values NULL (not 0)", async () => {
    const A = await setup();
    const H = istHour(6, 10);
    await insert(A.hid, A.dev, [
      { at: new Date(H.getTime() + 0), mq6: 300, mq2: 800, t: 24.5, h: 40 },
      { at: new Date(H.getTime() + 30_000), mq6: 4000, mq2: 900, v6: false, t: 25.5, h: 42 },     // MQ-6 invalid: not in MQ-6 stats
      { at: new Date(H.getTime() + 60_000), mq6: 320, mq2: 850, dht: false, t: 80, h: 99 },        // DHT invalid
      { at: new Date(H.getTime() + 300_000), mq6: 310, mq2: 820, t: null, h: null, src: "REAL_DURING_SOFTWARE_SIM" },
    ]);
    expect(await isDirty(A.dev, H)).toBe(true);
    await processDirty(worker);
    const r = await hourRow(A.dev, H);
    expect(await isDirty(A.dev, H)).toBe(false);
    expect([r!.readings, r!.valid_gas, r!.device_test]).toEqual([4, 3, 1]);
    expect([r!.mq6_min, r!.mq6_max, Number(r!.mq6_sum), r!.mq6_n]).toEqual([300, 320, 930, 3]);
    expect([r!.mq2_min, r!.mq2_max, Number(r!.mq2_sum), r!.mq2_n]).toEqual([800, 900, 3370, 4]);
    // temperature: 24.5 and 25.5 (the DHT-invalid 80 and the missing value are excluded)
    expect([Number(r!.t_min), Number(r!.t_max), Number(r!.t_sum), r!.t_n]).toEqual([24.5, 25.5, 50, 2]);
    // G = 90 s at 2.5 s sampling: pairs 0->30 (30 s), 30->60 (30 s, MQ-6 invalid: not monitored), 60->300 (90 s, gap 150..300)
    expect(r!.connected_s).toBeCloseTo(150, 6);
    expect(r!.monitored_s).toBeCloseTo(120, 6);
    expect(r!.evidence_window_s).toBe(90);
    expect(r!.gaps).toEqual([[H.getTime() / 1000 + 150, H.getTime() / 1000 + 300]]);
    expect(r!.last_ok).toBe(true);
  });

  it("an hour with no valid MQ-6 has NULL MQ-6 statistics and an hour without readings has no row", async () => {
    const A = await setup();
    const H = istHour(6, 12);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 1000), v6: false }, { at: new Date(H.getTime() + 2000), v6: false }]);
    await processDirty(worker);
    const r = await hourRow(A.dev, H);
    expect([r!.mq6_min, r!.mq6_max, r!.mq6_sum, r!.mq6_n, r!.valid_gas]).toEqual([null, null, null, 0, 0]);
    expect(await hourRow(A.dev, new Date(H.getTime() + HOUR))).toBeUndefined();
  });

  it("is idempotent and keeps the current (incomplete) hour raw", async () => {
    const A = await setup();
    const H = istHour(5, 9);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 5000), mq6: 250 }]);
    await insert(A.hid, A.dev, [{ at: new Date() }]);   // current hour
    await processDirty(worker);
    const first = await hourRow(A.dev, H);
    await sql`select public.rollup_reprocess(${H}, ${new Date(H.getTime() + HOUR)}, ${A.dev}, false)`;
    await processDirty(worker);
    const second = await hourRow(A.dev, H);
    expect({ ...second, computed_at: null }).toEqual({ ...first, computed_at: null });
    const current = new Date(Math.floor((Date.now() - Date.parse("2000-01-01T00:00:00+05:30")) / HOUR) * HOUR + Date.parse("2000-01-01T00:00:00+05:30"));
    expect(await isDirty(A.dev, current)).toBe(true);
    expect(await hourRow(A.dev, current)).toBeUndefined();
  });

  it("duplicate delivery (same device, boot, sequence) changes nothing; equal values with new sequence numbers are separate readings", async () => {
    const A = await setup();
    const H = istHour(5, 11);
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      values (${A.hid}, ${A.dev}, 'dup', 1, ${new Date(H.getTime() + 1000)}, 240, 770)`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      values (${A.hid}, ${A.dev}, 'dup', 1, ${new Date(H.getTime() + 1000)}, 240, 770) on conflict (device_id, boot_id, sequence_number) do nothing`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      values (${A.hid}, ${A.dev}, 'dup', 2, ${new Date(H.getTime() + 3500)}, 240, 770)`;
    await processDirty(worker);
    expect((await hourRow(A.dev, H))!.readings).toBe(2);
  });

  it("late readings re-mark a processed hour (generation increases) and the recomputation includes them", async () => {
    const A = await setup();
    const H = istHour(4, 8);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 600_000), mq6: 260 }]);
    await processDirty(worker);
    expect((await hourRow(A.dev, H))!.readings).toBe(1);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 10_000), mq6: 900 }]);         // arrives late, out of order
    const [mark] = await sql`select reason, generation from public.sensor_hourly_dirty where device_id = ${A.dev} and hour_start = ${H}`;
    expect(mark!.reason).toBe("late");
    await processDirty(worker);
    const r = await hourRow(A.dev, H);
    expect([r!.readings, r!.mq6_max, new Date(r!.first_at).getTime()]).toEqual([2, 900, H.getTime() + 10_000]);
  });

  it("a reading committed while the hour is being claimed is never lost (row lock + generation)", async () => {
    const A = await setup();
    const H = istHour(4, 14);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 1000), mq6: 241 }]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // an ingestion transaction re-marks H and stays open (holds the mark's row lock)
    const ingestion = sql.begin(async (tx) => {
      await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 2000), mq6: 777 }], tx);
      await gate;
    });
    await new Promise((r) => setTimeout(r, 300));
    await processDirty(worker);                             // skips the locked mark
    expect(await hourRow(A.dev, H)).toBeUndefined();
    release(); await ingestion;
    await processDirty(worker);
    const r = await hourRow(A.dev, H);
    expect([r!.readings, r!.mq6_max]).toEqual([2, 777]);
    expect(await isDirty(A.dev, H)).toBe(false);
  });

  it("an interrupted batch rolls back completely and is retried", async () => {
    const A = await setup();
    const H = istHour(4, 16);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 1000) }]);
    await expect(worker.begin(async (tx) => {
      await tx.unsafe("set local role jk_maintenance");
      await tx`select * from public.rollup_process_batch(5000)`;
      throw new Error("simulated crash");
    })).rejects.toThrow("simulated crash");
    expect(await isDirty(A.dev, H)).toBe(true);
    expect(await hourRow(A.dev, H)).toBeUndefined();
    await processDirty(worker);
    expect((await hourRow(A.dev, H))!.readings).toBe(1);
  });

  it("a device that moves to another household mid-hour keeps each reading with the household that owned it", async () => {
    const A = await setup();
    const B = await household(email("rollup-b"));
    const H = istHour(3, 10);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 1000), mq6: 250 }, { at: new Date(H.getTime() + 2000), mq6: 251 }]);
    await insert(B.hid, A.dev, [{ at: new Date(H.getTime() + 1_800_000), mq6: 600 }]);
    await processDirty(worker);
    const rows = await sql`select household_id, readings, mq6_max from public.sensor_hourly where device_id = ${A.dev} and hour_start = ${H} order by readings desc`;
    expect(rows.map((r) => [r.household_id, r.readings, r.mq6_max])).toEqual([[A.hid, 2, 251], [B.hid, 1, 600]]);
    // RLS: each administrator sees only their own household's summary; a system administrator sees none
    const eng = await user(email("eng-rollup"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${eng}`;
    const seen = async (uid: string) => (await as(uid, (tx) => tx`select household_id from public.sensor_hourly where device_id = ${A.dev}`)).map((r) => r.household_id);
    expect(await seen(A.admin)).toEqual([A.hid]);
    expect(await seen(B.admin)).toEqual([B.hid]);
    expect(await seen(eng)).toEqual([]);
  });
});

d("backfill of pre-Phase-4 history", () => {
  it("history recorded before the trigger is read raw until backfilled; backfill is resumable, idempotent and then complete", async () => {
    const A = await setup();
    const H = istHour(3, 4);
    // simulate readings stored before Phase 4: no marks
    await sql`alter table public.sensor_readings disable trigger sensor_readings_rollup_mark`;
    try { await insert(A.hid, A.dev, Array.from({ length: 30 }, (_, i) => ({ at: new Date(H.getTime() + i * 120_000 + 500), mq6: 230 + i }))); }
    finally { await sql`alter table public.sensor_readings enable trigger sensor_readings_rollup_mark`; }
    const [st0] = await sql`select backfill_enqueued_from from public.rollup_state`;
    await sql`update public.rollup_state set backfill_enqueued_from = backfill_boundary`;
    try {
      const admin = { id: A.admin, membership: { householdId: A.hid, householdName: "", role: "admin" as const } } as never;
      const range = parseRange({ range: "custom", from: istDate(H), to: istDate(H) });
      if (!range.ok) throw new Error("range");
      const raw = await svc.householdAnalytics(admin, range.value);
      expect(raw.aggregation.series.mode).toBe("raw");              // one IST day = 15-minute buckets: always raw
      expect(raw.aggregation.coverage!.rolledHours).toBe(0);        // nothing trusted before the backfill
      const dry = await backfill(worker, { windowHours: 24 * 4, maxWindows: 1, dryRun: true });
      expect(dry.hours).toBeGreaterThan(0);
      expect(await hourRow(A.dev, H)).toBeUndefined();              // dry run writes nothing
      const res = await backfill(worker, { windowHours: 24 * 30, maxWindows: 5 });
      expect(res.complete).toBe(true);
      expect((await sql`select backfill_enqueued_from::text v from public.rollup_state`)[0]!.v).toBe("-infinity");
      expect((await hourRow(A.dev, H))!.readings).toBe(30);
      const again = await backfill(worker, {});                    // idempotent: nothing left
      expect(again).toMatchObject({ hours: 0, complete: true });
      const hybrid = await svc.householdAnalytics(admin, range.value);
      expect(hybrid.aggregation.coverage!.rolledHours).toBeGreaterThan(0);
      expect(hybrid.sensor).toEqual(raw.sensor);
      expect(hybrid.coverage).toEqual(raw.coverage);
      expect(await validate(worker, { from: new Date(H.getTime() - HOUR), to: new Date(H.getTime() + HOUR), device: A.dev })).toEqual({ checked: 1, mismatched: 0 });
    } finally {
      await sql`update public.rollup_state set backfill_enqueued_from = ${st0!.backfill_enqueued_from}`;
    }
  });
});

d("hybrid analytics equal the raw reference", () => {
  it("over randomised multi-day telemetry: before processing, after processing, with late and dirty hours, at hourly and daily buckets", async () => {
    // paired mid-hour, 2.5 s sampling (G = 90 s), 5 s readings with outages crossing hours, a 3-hour outage,
    // IST midnight crossings, invalid gas and DHT readings, missing temperatures and a device-test stretch
    const start = istHour(9, 0);
    const paired = new Date(start.getTime() + 3 * HOUR + 17 * 60_000 + 3_000);
    const A = await setup(2500, paired);
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid, dht22_valid, temperature_celsius, humidity_percent, data_source)
      select ${A.hid}, ${A.dev}, 'eq', g, ${paired}::timestamptz + make_interval(secs => g * 5 + (g % 3) * 0.25),
             220 + (g * 7919) % 300, 700 + (g::bigint * 104729) % 400, g % 37 <> 0, g % 41 <> 0, g % 53 <> 0,
             case when g % 61 = 0 then null else 22 + ((g * 31) % 130) / 10.0 end, 35 + (g * 17) % 50,
             case when g between 20000 and 20500 then 'REAL_DURING_SOFTWARE_SIM'::public.reading_source else 'REAL'::public.reading_source end
        from generate_series(0, 4 * 17280) g
       where not (g % 17280 between 7000 and 7120)          -- 10-minute outage once a day
         and not (g between 30000 and 32160)                 -- 3-hour outage
         and not (g % 997 between 1 and 30)`;                // short gaps (~150 s > G)
    const admin = { id: A.admin, membership: { householdId: A.hid, householdName: "", role: "admin" as const } } as never;
    const ranges = [
      parseRange({ range: "custom", from: istDate(start), to: istDate(new Date(start.getTime() + 4 * 86_400_000)) }),   // hourly buckets
      parseRange({ range: "custom", from: istDate(new Date(start.getTime() - 3 * 86_400_000)), to: istDate(new Date(start.getTime() + 6 * 86_400_000)) }),  // daily buckets
    ].map((r) => { if (!r.ok) throw new Error("range"); return r.value; });
    expect(ranges.map((r) => r.bucket)).toEqual(["1 hour", "1 day"]);
    const compare = async (label: string) => {
      for (const r of ranges) {
        process.env.ANALYTICS_ROLLUPS = "off";
        const ref = await svc.householdAnalytics(admin, r);
        process.env.ANALYTICS_ROLLUPS = "on";
        const hyb = await svc.householdAnalytics(admin, r);
        expect(hyb.sensor, `${label} ${r.bucket} sensor`).toEqual(ref.sensor);
        expect(hyb.coverage, `${label} ${r.bucket} coverage`).toEqual(ref.coverage);
        if (label !== "unprocessed") expect(hyb.aggregation.series.rolledHours, label).toBeGreaterThan(24);
      }
    };
    try {
      await compare("unprocessed");
      await processDirty(worker, { limit: 500, maxBatches: 50 });
      await compare("processed");
      // a late reading at the start of an hour that follows a processed hour (changes that hour's
      // incoming link only at query time), plus late readings left unprocessed in other hours
      const late = new Date(paired.getTime() + 30030 * 5000);
      await insert(A.hid, A.dev, [{ at: late, mq6: 4000, v6: true }, { at: new Date(paired.getTime() + 2 * 86_400_000 + 7050 * 5000), t: null }]);
      await compare("late-dirty");
      await processDirty(worker, { limit: 500, maxBatches: 50 });
      await compare("reprocessed");
    } finally {
      delete process.env.ANALYTICS_ROLLUPS;
    }
  });

  it("averages that are exact rounding ties (mean 27.95 degrees C) round identically on both paths", async () => {
    // the Phase 4 benchmark's temperature pattern: 24 + (g % 80) / 10 has a mean of exactly 27.95 per 80 readings
    const day0 = istHour(12, 0);
    const A = await setup(10_000, new Date(day0.getTime() - 86_400_000));
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, temperature_celsius, humidity_percent)
      select ${A.hid}, ${A.dev}, 'tie', g, ${day0}::timestamptz + make_interval(secs => g * 30), 240, 770, 24 + (g % 80) / 10.0, 50 + (g % 2) * 0.05
        from generate_series(0, 2 * 2880 - 1) g`;
    await processDirty(worker, { limit: 500 });
    const admin = { id: A.admin, membership: { householdId: A.hid, householdName: "", role: "admin" as const } } as never;
    const r = parseRange({ range: "custom", from: istDate(new Date(day0.getTime() - 5 * 86_400_000)), to: istDate(new Date(day0.getTime() + 2 * 86_400_000)) });
    if (!r.ok) throw new Error("range");
    try {
      process.env.ANALYTICS_ROLLUPS = "off"; const ref = await svc.householdAnalytics(admin, r.value);
      process.env.ANALYTICS_ROLLUPS = "on"; const hyb = await svc.householdAnalytics(admin, r.value);
      expect(hyb.sensor).toEqual(ref.sensor);
      expect(ref.sensor.summary!.t.avg).toBe(28);           // exact 27.95 rounds half up to 28.0
      expect(ref.sensor.summary!.h.avg).toBe(50);           // exact 50.025 rounds to 50.0
    } finally { delete process.env.ANALYTICS_ROLLUPS; }
  });
});

d("retention respects rollups", () => {
  it("raw readings are deleted only after their hour is summarised; summaries remain; purged hours are never recomputed", async () => {
    const A = await setup();
    const H = istHour(40, 10);
    await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 1000), mq6: 260 }, { at: new Date(H.getTime() + 61_000), mq6: 270 }]);
    const [st0] = await sql`select raw_purged_before from public.rollup_state`;
    try {
      const before = await retention(worker, { days: 30, dryRun: false, rollupDays: 400 });
      expect(before.blockedUnsummarised).toBeGreaterThanOrEqual(2);
      expect((await sql`select count(*)::int n from public.sensor_readings where device_id = ${A.dev}`)[0]!.n).toBe(2);
      await processDirty(worker);
      const after = await retention(worker, { days: 30 });
      expect(after.deleted).toBeGreaterThanOrEqual(2);
      expect((await sql`select count(*)::int n from public.sensor_readings where device_id = ${A.dev}`)[0]!.n).toBe(0);
      const kept = await hourRow(A.dev, H);
      expect([kept!.readings, kept!.mq6_max]).toEqual([2, 270]);
      // a mark for a purged hour must not wipe the summary
      await insert(A.hid, A.dev, [{ at: new Date(H.getTime() + 120_000), mq6: 999 }]);
      const p = await processDirty(worker);
      expect(p.skippedPurged).toBeGreaterThanOrEqual(1);
      expect((await hourRow(A.dev, H))!.mq6_max).toBe(270);
      // the maintenance role cannot delete recent raw readings, whatever it asks for
      await insert(A.hid, A.dev, [{ at: new Date(Date.now() - 60_000) }]);
      const n = await worker.begin(async (tx) => { await tx.unsafe("set local role jk_maintenance"); return (await tx`delete from public.sensor_readings where device_id = ${A.dev}`).count; });
      expect(n).toBe(1);            // only the 40-day-old late reading; the recent one is protected
      expect((await sql`select count(*)::int n from public.sensor_readings where device_id = ${A.dev} and sampled_at > now() - interval '1 day'`)[0]!.n).toBe(1);
    } finally {
      await sql`update public.rollup_state set raw_purged_before = ${st0!.raw_purged_before}`;
    }
  });
});
