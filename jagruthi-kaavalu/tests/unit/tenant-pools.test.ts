/* Phase 4.5: bounds of the household-database pool manager, without a database (postgres.js pools are
 * lazy: no connection is opened unless a query runs, and these callbacks never query). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TenantPoolManager, TenantUnavailable } from "@/lib/server/tenancy/pools";
import { poolLimits, type PoolLimits } from "@/lib/server/tenancy/config";

const limits = (o: Partial<PoolLimits> = {}): PoolLimits => ({ perTenant: 2, maxPools: 3, globalMax: 4, idleMs: 60_000, acquireTimeoutMs: 200,
  statementTimeoutMs: 1_000, failureBackoffMs: 500, ...o });
const spec = (db: string, credVersion = 1) => ({ database: db, credVersion, url: () => `postgres://u:p@127.0.0.1:1/${db}` });
const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => { resolve = r; }); return { p, resolve }; };

let m: TenantPoolManager | null = null;
afterEach(async () => { await m?.shutdown(); m = null; });

describe("tenant pool manager", () => {
  it("reuses one pool per household and credential version; never shares between households", async () => {
    m = new TenantPoolManager(limits());
    const seen: unknown[] = [];
    await m.with(spec("jk_t_aaaaaaaaaaaaaaaa"), async (sql) => { seen.push(sql); });
    await m.with(spec("jk_t_aaaaaaaaaaaaaaaa"), async (sql) => { seen.push(sql); });
    await m.with(spec("jk_t_bbbbbbbbbbbbbbbb"), async (sql) => { seen.push(sql); });
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[0]);
    expect(m.stats()).toMatchObject({ cachedPools: 2, activePools: 0, inFlight: 0 });
  });

  it("a new credential version retires (drains) the old pool", async () => {
    m = new TenantPoolManager(limits());
    let a: unknown, b: unknown;
    await m.with(spec("jk_t_aaaaaaaaaaaaaaaa", 1), async (sql) => { a = sql; });
    await m.with(spec("jk_t_aaaaaaaaaaaaaaaa", 2), async (sql) => { b = sql; });
    expect(b).not.toBe(a);
    expect(m.stats()).toMatchObject({ cachedPools: 1, retirements: 1 });
  });

  it("evicts the least recently used IDLE pool when full, and never one with work in flight", async () => {
    m = new TenantPoolManager(limits({ maxPools: 2 }));
    const hold = deferred();
    const busy = m.with(spec("jk_t_1111111111111111"), () => hold.p);           // in flight the whole time
    await m.with(spec("jk_t_2222222222222222"), async () => {});
    await m.with(spec("jk_t_3333333333333333"), async () => {});                // evicts 2222 (idle), not 1111
    expect(m.stats()).toMatchObject({ cachedPools: 2, evictions: 1, activePools: 1 });
    // all pools busy for longer than the acquisition timeout: a new household waits that long (Phase 5.1),
    // then is refused (bounded), never queued forever
    const hold2 = deferred();
    const busy2 = m.with(spec("jk_t_3333333333333333"), () => hold2.p);
    await vi.waitFor(() => expect(m!.stats().activePools).toBe(2));
    const t0 = Date.now();
    await expect(m.with(spec("jk_t_4444444444444444"), async () => {})).rejects.toMatchObject({ code: "TENANT_POOL_SATURATED" });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
    expect(m.stats().cachedPools).toBe(2);
    hold.resolve(); hold2.resolve();
    await Promise.all([busy, busy2]);
  });

  it("the global in-flight limit returns TENANT_POOL_SATURATED after the acquisition timeout", async () => {
    m = new TenantPoolManager(limits({ globalMax: 2, acquireTimeoutMs: 150 }));
    const hold = deferred();
    const a = m.with(spec("jk_t_aaaaaaaaaaaaaaaa"), () => hold.p);
    const b = m.with(spec("jk_t_bbbbbbbbbbbbbbbb"), () => hold.p);
    const t0 = Date.now();
    await expect(m.with(spec("jk_t_cccccccccccccccc"), async () => {})).rejects.toBeInstanceOf(TenantUnavailable);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    expect(m.stats()).toMatchObject({ inFlight: 2, saturationEvents: 1 });
    // a waiter that gets a slot in time proceeds
    const c = m.with(spec("jk_t_cccccccccccccccc"), async () => "ran");
    hold.resolve();
    await Promise.all([a, b]);
    await expect(c).resolves.toBe("ran");
  });

  it("an unreachable household backs off (fails fast, doubling) without affecting others", async () => {
    m = new TenantPoolManager(limits({ failureBackoffMs: 300 }));
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await expect(m.with(spec("jk_t_dddddddddddddddd"), async () => { throw refused; })).rejects.toBe(refused);
    let called = false;
    await expect(m.with(spec("jk_t_dddddddddddddddd"), async () => { called = true; })).rejects.toMatchObject({ code: "TENANT_UNAVAILABLE" });
    expect(called).toBe(false);
    await expect(m.with(spec("jk_t_eeeeeeeeeeeeeeee"), async () => "other")).resolves.toBe("other");
    expect(m.stats()).toMatchObject({ connectionFailures: 1, backoffTenants: 1 });
    // application errors (not connection errors) do not trigger back-off
    await expect(m.with(spec("jk_t_ffffffffffffffff"), async () => { throw Object.assign(new Error("x"), { code: "23505" }); })).rejects.toThrow("x");
    await expect(m.with(spec("jk_t_ffffffffffffffff"), async () => "ok")).resolves.toBe("ok");
  });

  it("idle pools are closed after idleMs; shutdown refuses new work", async () => {
    m = new TenantPoolManager(limits({ idleMs: 1_000 }));
    await m.with(spec("jk_t_aaaaaaaaaaaaaaaa"), async () => {});
    await m.evictIdle(Date.now() + 500);
    expect(m.stats().cachedPools).toBe(1);
    await m.evictIdle(Date.now() + 1_500);
    expect(m.stats()).toMatchObject({ cachedPools: 0, evictions: 1 });
    await m.shutdown();
    await expect(m.with(spec("jk_t_aaaaaaaaaaaaaaaa"), async () => {})).rejects.toMatchObject({ code: "TENANT_POOL_CLOSED" });
  });

  it("limits are bounded and default to at most 32 tenant connections per process", () => {
    const d = poolLimits({} as NodeJS.ProcessEnv);
    expect(d.perTenant * d.maxPools).toBeLessThanOrEqual(32);
    // out-of-range configuration is refused at start-up, not silently used
    expect(() => poolLimits({ TENANT_POOL_PER_TENANT: "500" } as unknown as NodeJS.ProcessEnv)).toThrow(/between 1 and 10/);
  });

  it("Phase 5.1: when every pool is busy, another household waits for one to become idle and then proceeds", async () => {
    m = new TenantPoolManager(limits({ maxPools: 2, acquireTimeoutMs: 2_000 }));
    const h1 = deferred(), h2 = deferred();
    const a = m.with(spec("jk_t_1111111111111111"), () => h1.p);
    const b = m.with(spec("jk_t_2222222222222222"), () => h2.p);
    await vi.waitFor(() => expect(m!.stats().activePools).toBe(2));
    let ran = false;
    const c = m.with(spec("jk_t_3333333333333333"), async () => { ran = true; return "third"; });
    await vi.waitFor(() => expect(m!.stats().waitingForPool).toBe(1));
    expect(ran).toBe(false);
    h1.resolve();                                       // 1111 becomes idle: evicted for 3333
    await expect(c).resolves.toBe("third");
    expect(m.stats()).toMatchObject({ cachedPools: 2, saturationEvents: 0, waitingForPool: 0 });
    h2.resolve();
    await Promise.all([a, b]);
  });

  it("Phase 5.1: 25 households at once with the default 16 pools and 20 slots: none refused, the cache never exceeds its bound", async () => {
    m = new TenantPoolManager(limits({ perTenant: 2, maxPools: 16, globalMax: 20, acquireTimeoutMs: 5_000 }));
    let maxCached = 0, maxActive = 0;
    const dbs = Array.from({ length: 25 }, (_, i) => `jk_t_${String(i).padStart(16, "0")}`);
    const results = await Promise.allSettled(dbs.map((db) => m!.with(spec(db), async () => {
      const st = m!.stats();
      maxCached = Math.max(maxCached, st.cachedPools); maxActive = Math.max(maxActive, st.activePools);
      await new Promise((r) => setTimeout(r, 40));     // a status query's worth of work
      return db;
    })));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    expect(maxCached).toBeLessThanOrEqual(16);
    expect(maxActive).toBeLessThanOrEqual(16);
    expect(m.stats()).toMatchObject({ saturationEvents: 0, inFlight: 0, waitingForPool: 0 });
  });

  it("Phase 5.1: a pool created for one caller is never evicted before that caller has used it", async () => {
    // one pool slot, many households arriving together: every callback must get a pool that is not closing
    m = new TenantPoolManager(limits({ maxPools: 1, globalMax: 10, acquireTimeoutMs: 5_000 }));
    const used: string[] = [];
    await Promise.all(Array.from({ length: 10 }, (_, i) => m!.with(spec(`jk_t_${String(i).padStart(16, "a")}`), async (sql) => {
      expect(m!.stats().cachedPools).toBe(1);
      expect(sql).toBeTruthy();
      used.push(String(i));
      await new Promise((r) => setTimeout(r, 5));
    })));
    expect(used).toHaveLength(10);
    expect(m.stats()).toMatchObject({ saturationEvents: 0, cachedPools: 1 });
  });
});
