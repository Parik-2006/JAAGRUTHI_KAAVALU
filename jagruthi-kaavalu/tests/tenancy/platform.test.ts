/* Phase 4.5: system-administrator platform pages in DATABASE mode read only the synchronised projections
 * (no double counting with legacy shared rows), report freshness (fresh / stale / missing), extract the
 * research dataset household by household with consent checked in the control plane, and the
 * infrastructure view never carries database names, logins, credentials or connection strings. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { TEST_URL, harness, applyHarnessEnv } from "./harness";
import { closeFixtures, cpAdmin, credentials, h, newHousehold, newUser, provisionCtx, tenantConn } from "./fixtures";
import { provisionTenant } from "../../src/lib/server/tenancy/provision";
import { TenantPoolManager } from "../../src/lib/server/tenancy/pools";
import type { MaintCtx } from "../../src/lib/server/tenancy/maintenance";

if (harness) applyHarnessEnv(harness);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));
const d = TEST_URL && harness ? describe : describe.skip;

let worker: postgres.Sql;
let ctx: MaintCtx;
let mt: typeof import("../../src/lib/server/tenancy/maintenance");
let platform: typeof import("@/lib/server/platform");
let sys: { id: string; systemRole: "system_admin" };

/** Household with a REGISTERED physical device (control plane) attached in its database with the
 *  registry's generation, and `hours` hours of readings ending 2 h ago. */
async function household(tag: string, consent: boolean, hours = 2) {
  const x = await newHousehold(tag);
  const res = await provisionTenant(provisionCtx(), x.hid);
  const serial = `JK-PL${tag.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8)}`;
  const [dv] = await cpAdmin()`insert into public.devices (serial, household_id, kind, state, paired_at) values (${serial}, ${x.hid}, 'physical', 'active', now() - interval '1 day')
    returning id, assignment_generation g`;
  await cpAdmin()`update public.households set research_consent = ${consent} where id = ${x.hid}`;
  const c = await credentials(x.hid);
  const conn = tenantConn(res.database, c.runtime.login, c.runtime.password);
  try {
    await conn.begin(async (tx) => {
      await tx.unsafe("set local role jk_tenant_service");
      await tx`select jk_tenant.attach_device(${dv!.id}::uuid, ${serial}, 'physical', 'Kitchen', 'fw', false, now() - interval '1 day', ${dv!.g})`;
      await tx`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc,
          temperature_celsius, humidity_percent, sensor_uptime_s, assignment_generation)
        select ${x.hid}, ${dv!.id}, 'b1', i, date_trunc('hour', now()) - make_interval(hours => ${hours} + 2) + make_interval(secs => i * 2.5),
               240 + (i % 7), 776, 27.0, 45.0, i, ${dv!.g}
          from generate_series(0, ${hours * 1440 - 1}) i`;
    });
  } finally { await conn.end(); }
  return { ...x, db: res.database, dev: dv!.id as string };
}

d("platform intelligence in database mode", () => {
  beforeAll(async () => {
    worker = postgres(h.workerUrl, { max: 3, onnotice: () => {} });
    ctx = { control: worker, server: h.server, pools: new TenantPoolManager(), env: { ...process.env, TENANT_SECRET_KEYS: h.secretKeys }, owner: "test-platform" };
    mt = await import("../../src/lib/server/tenancy/maintenance");
    platform = await import("@/lib/server/platform");
    const id = await newUser("sysadmin");
    await cpAdmin()`update public.profiles set system_role = 'system_admin' where id = ${id}`;
    sys = { id, systemRole: "system_admin" };
  });
  afterAll(async () => {
    await ctx?.pools.shutdown();
    await worker?.end({ timeout: 2 });
    const { tenantPools } = await import("@/lib/server/tenancy/pools");
    await tenantPools().shutdown();
    const { db } = await import("@/lib/server/db");
    await db().end({ timeout: 2 });
    await closeFixtures();
  });

  it("projections only: device hours come from synchronised household databases; legacy shared rows are not counted twice", async () => {
    const x = await household("hours", false);
    await mt.maintenancePass(ctx, { only: [x.hid], rollup: true, sync: true });
    const { parseRange } = await import("@/lib/domain/analytics");
    const pr = parseRange({ range: "24h" });
    if (!pr.ok) throw new Error("range");
    const viaProjection = async () => (await cpAdmin().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: sys.id, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      return tx`select coalesce(sum(readings), 0)::int n from public.platform_device_hours(${pr.value.from}, ${pr.value.to}) where device_id = ${x.dev}`;
    }))[0]!.n as number;
    const before = await viaProjection();
    expect(before).toBe(2 * 1440);
    // a stale shared-mode row for the same device/hour (e.g. left by a legacy migration) is ignored in database mode
    await cpAdmin()`insert into public.sensor_hourly (device_id, household_id, hour_start, readings, valid_gas, device_test, first_at, last_at, evidence_window_s, connected_s, monitored_s, gaps, aggregation_version, mq6_n, mq2_n, t_n, h_n, last_ok)
      select device_id, household_id, hour_start, 999, 999, 0, hour_start, hour_start, 3600, 3600, 3600, '[]'::jsonb, 1, 0, 0, 0, 0, true from public.platform_tenant_hours where household_id = ${x.hid} limit 1`;
    expect(await viaProjection()).toBe(before);
  }, 180_000);

  it("freshness: fresh after a sync, stale when old, missing before the first sync", async () => {
    const synced = await household("fresh", false, 1);
    const never = await newHousehold("never");
    await provisionTenant(provisionCtx(), never.hid);
    await mt.maintenancePass(ctx, { only: [synced.hid], rollup: true, sync: true });
    const infra = await platform.tenancyInfrastructure(sys as never);
    const ref = async (hid: string) => (await cpAdmin()`select public.household_ref(${hid}::uuid) r`)[0]!.r as string;
    const byRef = new Map(infra.households.map((x) => [x.ref, x]));
    expect(byRef.get(await ref(synced.hid))).toMatchObject({ status: "ready", syncState: "fresh" });
    expect(byRef.get(await ref(never.hid))).toMatchObject({ status: "ready", syncState: "missing", syncedAt: null });
    await cpAdmin()`update public.platform_tenant_snapshots set synced_at = now() - interval '3 hours' where household_id = ${synced.hid}`;
    const later = new Map((await platform.tenancyInfrastructure(sys as never)).households.map((x) => [x.ref, x]));
    expect(later.get(await ref(synced.hid))!.syncState).toBe("stale");
    // household detail shows the synchronisation state
    const detail = await platform.platformHouseholdDetail(sys as never, await ref(synced.hid));
    expect(JSON.stringify(detail)).toContain("stale");
  }, 180_000);

  it("the infrastructure view carries no database names, logins, credentials or connection strings", async () => {
    const x = await household("infra", false, 1);
    await mt.maintenancePass(ctx, { only: [x.hid], rollup: true, sync: true });
    const infra = await platform.tenancyInfrastructure(sys as never);
    const json = JSON.stringify(infra);
    const c = await credentials(x.hid);
    expect(json).not.toContain(x.db);
    expect(json).not.toMatch(/jk_tt?_[0-9a-f]{16}/);
    for (const s of [c.runtime.login, c.runtime.password, c.maintenance.password, h.provisioner.login, h.provisioner.password, "postgres://", "postgresql://"]) {
      expect(json).not.toContain(s);
    }
    expect(json).not.toMatch(/"(password|ciphertext|iv|tag|login|connectionString|url)"\s*:/i);
    expect(infra.mode).toBe("database");
    expect(infra.households.every((r) => /^H-[0-9A-F]{8}$/i.test(r.ref))).toBe(true);
    // and an ordinary member cannot call it
    const member = { id: x.admin, systemRole: "user" };
    await expect(platform.tenancyInfrastructure(member as never)).rejects.toMatchObject({ status: 403 });
  }, 180_000);

  it("research extraction: consent is checked in the control plane; never-consented and withdrawn households are excluded", async () => {
    const yes = await household("rs-yes", true, 2);
    const no = await household("rs-no", false, 2);
    const gone = await household("rs-gone", true, 2);
    await cpAdmin()`update public.households set research_consent = false where id = ${gone.hid}`;   // withdrawn
    await mt.maintenancePass(ctx, { only: [yes.hid, no.hid, gone.hid], rollup: true, sync: true });
    const { parseRange } = await import("@/lib/domain/analytics");
    const pr = parseRange({ range: "24h" });
    if (!pr.ok) throw new Error("range");
    const rows = await platform.researchDataset(sys as never, pr.value, "Phase 4.5 consent enforcement test");
    expect(rows.length).toBe(2);                                     // two hourly rows, both from the consenting household
    const json = JSON.stringify(rows);
    for (const id of [yes.dev, no.dev, gone.dev, yes.hid, no.hid, gone.hid]) expect(json).not.toContain(id);
    expect(new Set(rows.map((r) => r.device_key)).size).toBe(1);
    expect(rows.every((r) => /^[0-9a-f]{12}$/.test(r.device_key))).toBe(true);
    expect(rows.reduce((s, r) => s + Number(r.readings), 0)).toBe(2 * 1440);
    // the device key is salted per export: not linkable across exports
    const again = await platform.researchDataset(sys as never, pr.value, "Phase 4.5 consent enforcement test");
    expect(again[0]!.device_key).not.toBe(rows[0]!.device_key);
    const [rec] = await cpAdmin()`select dataset, row_count, details from public.research_exports where requested_by = ${sys.id} order by created_at desc limit 1`;
    expect(rec).toMatchObject({ dataset: "hourly_consented_physical", row_count: 2 });
    expect(rec!.details as Record<string, unknown>).toMatchObject({ source: "household_databases", households_unavailable: 0, complete: true });
    // the re-check after extraction drops a household that withdrew meanwhile
    const still = await cpAdmin().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: sys.id, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      return tx`select x::text from public.platform_research_still_consenting(${[yes.hid, no.hid, gone.hid]}::uuid[]) x`;
    });
    expect(still.map((r) => r.x)).toEqual([yes.hid]);
    // the system administrator cannot change a household's consent
    await expect(cpAdmin().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: sys.id, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      const r = await tx`update public.households set research_consent = false where id = ${yes.hid}`;
      if (r.count === 0) throw new Error("permission denied (no row visible)");
    })).rejects.toThrow(/permission denied/);
    await cpAdmin()`update public.households set research_consent = false where id = ${yes.hid}`;
    expect(await platform.researchDataset(sys as never, pr.value, "Phase 4.5 consent enforcement test")).toHaveLength(0);
    // the shared-mode SQL extraction refuses to run in database mode (it cannot see household databases)
    await expect(cpAdmin().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: sys.id, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      return tx`select * from public.platform_research_dataset(${pr.value.from}, ${pr.value.to}, ${"Phase 4.5 consent enforcement test"})`;
    })).rejects.toThrow(/USE_TENANT_RESEARCH_EXTRACTION/);
  }, 240_000);
});
