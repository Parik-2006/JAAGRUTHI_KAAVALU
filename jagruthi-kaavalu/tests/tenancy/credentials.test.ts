/* Phase 4.5: per-household credential rotation, master-key re-wrap and the startup mode check, on real
 * household databases. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { TEST_URL, harness, applyHarnessEnv } from "./harness";
import { closeFixtures, cpAdmin, credentials, h, newHousehold, provisionCtx, tryConnect } from "./fixtures";
import { provisionTenant, rewrapTenantCredentials, rotateTenantCredentials } from "../../src/lib/server/tenancy/provision";

if (harness) applyHarnessEnv(harness);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));
const d = TEST_URL && harness ? describe : describe.skip;

const member = (id: string, hid: string) => ({ id, email: "x@t45.local", displayName: "", emailVerified: true, systemRole: "user", locale: "en",
  membership: { householdId: hid, householdName: "Home", role: "admin" } });

d("tenant credentials and mode safety", () => {
  let queries: typeof import("@/lib/server/queries");
  let pools: typeof import("@/lib/server/tenancy/pools");
  let household: typeof import("@/lib/server/tenancy/household");
  beforeAll(async () => {
    queries = await import("@/lib/server/queries");
    pools = await import("@/lib/server/tenancy/pools");
    household = await import("@/lib/server/tenancy/household");
  });
  afterAll(async () => {
    await pools?.tenantPools().shutdown();
    const { db } = await import("@/lib/server/db");
    await db().end({ timeout: 2 });
    await closeFixtures();
  });

  it("rotation: the old password stops working, the router picks up the new version and drains the old pool", async () => {
    const x = await newHousehold("rot");
    const res = await provisionTenant(provisionCtx(), x.hid);
    const u = member(x.admin, x.hid);
    await queries.householdStatus(u as never);                       // opens a pool for credential version 1
    const before = await credentials(x.hid);
    expect(before.runtime.version).toBe(1);
    const retiredBefore = pools.tenantPools().stats().retirements;

    const v = await rotateTenantCredentials(provisionCtx(), x.hid);
    expect(v).toBe(2);
    const after = await credentials(x.hid);
    expect(after.runtime.version).toBe(2);
    expect(after.runtime.password).not.toBe(before.runtime.password);
    // the previous passwords are refused at connect time (SCRAM)
    expect(await tryConnect(res.database, before.runtime.login, before.runtime.password)).toMatch(/^28P01/);
    expect(await tryConnect(res.database, before.maintenance.login, before.maintenance.password)).toMatch(/^28P01/);
    expect(await tryConnect(res.database, after.runtime.login, after.runtime.password)).toBe("OK");
    // the next request routes with version 2 (new pool) and the version-1 pool is retired
    await queries.householdStatus(u as never);
    expect((pools.tenantPools().stats().retirements)).toBeGreaterThan(retiredBefore);
    // only the live version of each purpose remains usable; history is kept but retired
    const rows = await cpAdmin()`select purpose, version, retired_at is null as live from public.tenant_credentials where household_id = ${x.hid} order by purpose, version`;
    expect(rows.filter((r) => r.live).map((r) => `${r.purpose}:${r.version}`)).toEqual(["maintenance:2", "runtime:2"]);
    const [audit] = await cpAdmin()`select details from public.audit_logs where household_id = ${x.hid} and action = 'tenant.credentials_rotated'`;
    expect(audit!.details).toEqual({ version: 2 });
    expect(JSON.stringify(audit)).not.toContain(after.runtime.password);
  }, 120_000);

  it("master-key re-wrap: credentials move to the new key and remain decryptable; the old key is then unnecessary", async () => {
    const x = await newHousehold("rewrap");
    await provisionTenant(provisionCtx(), x.hid);
    const plainBefore = (await credentials(x.hid)).runtime.password;
    const newKey = `t2:${randomBytes(32).toString("base64")}`;
    const both = `${h.secretKeys},${newKey}`;
    const ctx = { ...provisionCtx(), env: { ...process.env, TENANT_SECRET_KEYS: both, TENANT_SECRET_ACTIVE_KEY: "t2" } };
    const r = await rewrapTenantCredentials(ctx);
    expect(r.active).toBe("t2");
    expect(r.failedHouseholds).not.toContain(x.hid);
    // only credentials that cannot be decrypted (deliberately corrupted by other tests) are left behind
    const [cnt] = await cpAdmin()`select count(*)::int n from public.tenant_credentials where retired_at is null and key_id <> 't2'
      and household_id <> all(${r.failedHouseholds}::uuid[])`;
    expect(cnt!.n).toBe(0);
    expect(r.rewrapped).toBeGreaterThanOrEqual(2);
    const [k] = await cpAdmin()`select array_agg(distinct key_id) ks from public.tenant_credentials where household_id = ${x.hid} and retired_at is null`;
    expect(k!.ks).toEqual(["t2"]);
    // decryptable with ONLY the new key; the same database password
    const { aadFor, decryptSecret } = await import("../../src/lib/server/tenancy/secrets");
    const [c] = await cpAdmin()`select key_id, iv, ciphertext, tag, version from public.tenant_credentials where household_id = ${x.hid} and purpose = 'runtime' and retired_at is null`;
    const onlyNew = { ...process.env, TENANT_SECRET_KEYS: newKey, TENANT_SECRET_ACTIVE_KEY: "t2" };
    expect(decryptSecret({ keyId: c!.key_id, iv: c!.iv, ciphertext: c!.ciphertext, tag: c!.tag }, aadFor(x.hid, "runtime", c!.version), onlyNew)).toBe(plainBefore);
    // a ciphertext cannot be moved to another household or purpose (AAD binding)
    expect(() => decryptSecret({ keyId: c!.key_id, iv: c!.iv, ciphertext: c!.ciphertext, tag: c!.tag }, aadFor(x.hid, "maintenance", c!.version), onlyNew)).toThrow("TENANT_SECRET_INVALID");
    // idempotent
    expect((await rewrapTenantCredentials(ctx)).rewrapped).toBe(0);
    // put the harness key back as the active key for the other tests in this file
    await rewrapTenantCredentials({ ...provisionCtx(), env: { ...process.env, TENANT_SECRET_KEYS: both, TENANT_SECRET_ACTIVE_KEY: "t1" } });
  }, 120_000);

  it("a configured mode that differs from the control plane's recorded mode fails closed (503)", async () => {
    const x = await newHousehold("mode");
    await provisionTenant(provisionCtx(), x.hid);
    const u = member(x.admin, x.hid);
    await cpAdmin()`update public.tenancy_settings set mode = 'shared'`;
    household.resetTenancyModeCheck();
    try {
      await expect(queries.householdStatus(u as never)).rejects.toMatchObject({ code: "TENANCY_MODE_MISMATCH", status: 503 });
      process.env.TENANCY_MODE = "shared";   // and the reverse: shared process, database control plane
      await cpAdmin()`update public.tenancy_settings set mode = 'database'`;
      household.resetTenancyModeCheck();
      await expect(queries.householdStatus(u as never)).rejects.toMatchObject({ code: "TENANCY_MODE_MISMATCH", status: 503 });
    } finally {
      await cpAdmin()`update public.tenancy_settings set mode = 'database'`;
      process.env.TENANCY_MODE = "database";
      household.resetTenancyModeCheck();
    }
    expect((await queries.householdStatus(u as never)).householdName).toBeDefined();
  }, 120_000);
});
