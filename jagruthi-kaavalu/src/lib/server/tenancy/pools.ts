/* Bounded connection pools for household databases (Phase 4.5).
 *
 * One small postgres.js pool per household database, created lazily, reused while warm, closed when idle,
 * and evicted least-recently-used when the cache is full. Bounds (config.ts poolLimits):
 *   * at most `perTenant` connections per household (one household cannot take every connection);
 *   * at most `maxPools` pools cached, so at most maxPools x perTenant connections per process;
 *   * at most `globalMax` tenant transactions in flight per process (global semaphore with an
 *     acquisition timeout: callers get TENANT_POOL_SATURATED instead of queueing forever);
 *   * a pool with work in flight (refs > 0) is never evicted or closed;
 *   * Phase 5.1: when every cached pool is busy, a request for another household WAITS for one to become
 *     idle (bounded by acquireTimeoutMs, the same deadline as the semaphore) and is refused with
 *     TENANT_POOL_SATURATED only after that. Before, it was refused at once: with 25 households asking at
 *     the same time and 16 pools, 9 requests failed (Phase 4.5 benchmark C, saturationEvents 9). A pool
 *     is reserved for its creator the moment it is cached (refs 1), and pool slots are reserved before
 *     the connection URL is resolved, so a fresh pool can't be evicted before use and the cache never
 *     exceeds maxPools;
 *   * a household whose database cannot be reached is put in a back-off window (doubling, max 60 s):
 *     requests fail fast with TENANT_UNAVAILABLE instead of hammering it (no retry storm), and other
 *     households are unaffected;
 *   * pools are keyed by database AND credential version: after a credential rotation the old pool is
 *     drained and closed, never reused with the new identity, and never shared between households.
 * Per process: the web server, the worker and each CLI run have their own manager. */
import postgres from "postgres";
import { poolLimits, type PoolLimits } from "./config";

export class TenantUnavailable extends Error {
  constructor(public code: "TENANT_UNAVAILABLE" | "TENANT_POOL_SATURATED" | "TENANT_POOL_CLOSED", public retryAfterMs = 0) { super(code); }
}

type Entry = {
  key: string; database: string; credVersion: number; sql: postgres.Sql;
  refs: number; lastUsed: number; closing: boolean;
};
type Failure = { until: number; backoffMs: number; count: number };

export type PoolStats = {
  cachedPools: number; activePools: number; idlePools: number; inFlight: number; waiting: number; waitingForPool: number;
  limits: PoolLimits; acquisitionFailures: number; saturationEvents: number; connectionFailures: number;
  evictions: number; retirements: number; backoffTenants: number;
};

export type PoolSpec = { database: string; credVersion: number; url: () => Promise<string> | string };

class Semaphore {
  private active = 0;
  private queue: { resolve: () => void; timer: ReturnType<typeof setTimeout> }[] = [];
  constructor(private max: number) {}
  get inFlight() { return this.active; }
  get waiting() { return this.queue.length; }
  acquire(timeoutMs: number): Promise<void> {
    if (this.active < this.max) { this.active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const item = { resolve: () => { clearTimeout(item.timer); this.active++; resolve(); }, timer: setTimeout(() => {
        this.queue = this.queue.filter((q) => q !== item);
        reject(new TenantUnavailable("TENANT_POOL_SATURATED", timeoutMs));
      }, timeoutMs) };
      this.queue.push(item);
    });
  }
  release() {
    this.active--;
    const next = this.queue.shift();
    if (next) next.resolve();
  }
}

export class TenantPoolManager {
  private pools = new Map<string, Entry>();
  private creating = new Map<string, Promise<Entry>>();
  private failures = new Map<string, Failure>();
  private sem: Semaphore;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private counters = { acquisitionFailures: 0, saturationEvents: 0, connectionFailures: 0, evictions: 0, retirements: 0 };
  /** pool slots promised to creators that have not cached their pool yet */
  private reserved = 0;
  /** callers waiting for a cached pool to become idle (woken when one does, or when a slot frees) */
  private roomWaiters = new Set<() => void>();

  constructor(public readonly limits: PoolLimits = poolLimits()) {
    this.sem = new Semaphore(limits.globalMax);
    this.timer = setInterval(() => { void this.evictIdle(); }, Math.min(limits.idleMs, 30_000));
    this.timer.unref?.();
  }

  /** Runs fn with the household's pool. The pool is protected from eviction while fn runs. */
  async with<T>(spec: PoolSpec, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    if (this.closed) throw new TenantUnavailable("TENANT_POOL_CLOSED");
    const f = this.failures.get(spec.database);
    if (f && f.until > Date.now()) { this.counters.acquisitionFailures++; throw new TenantUnavailable("TENANT_UNAVAILABLE", f.until - Date.now()); }
    const deadline = Date.now() + this.limits.acquireTimeoutMs;
    try {
      await this.sem.acquire(this.limits.acquireTimeoutMs);
    } catch (e) {
      this.counters.saturationEvents++;
      this.counters.acquisitionFailures++;
      throw e;
    }
    let entry: Entry | undefined;
    try {
      entry = await this.entry(spec, deadline);    // returned with this caller's reference already taken
      entry.lastUsed = Date.now();
      const out = await fn(entry.sql);
      this.failures.delete(spec.database);
      return out;
    } catch (e) {
      if (isConnectionError(e)) this.recordFailure(spec.database);
      throw e;
    } finally {
      if (entry) {
        entry.refs--; entry.lastUsed = Date.now();
        if (entry.refs === 0) { if (entry.closing) void this.close(entry); this.wakeRoomWaiters(); }
      }
      this.sem.release();
    }
  }

  private recordFailure(database: string) {
    this.counters.connectionFailures++;
    const prev = this.failures.get(database);
    const backoffMs = Math.min(60_000, prev ? prev.backoffMs * 2 : this.limits.failureBackoffMs);
    this.failures.set(database, { until: Date.now() + backoffMs, backoffMs, count: (prev?.count ?? 0) + 1 });
    // the pool may hold broken connections (server restart): drop it; a new one is created after back-off
    const e = this.pools.get(database);
    if (e) this.retire(e);
  }

  /** The household's pool, with one reference taken for the caller. Every check-and-take happens without an
   *  await in between, so no other caller can evict the pool in the gap. */
  private async entry(spec: PoolSpec, deadline: number): Promise<Entry> {
    for (;;) {
      const cur = this.pools.get(spec.database);
      if (cur && !cur.closing && cur.credVersion === spec.credVersion) { cur.refs++; return cur; }
      if (cur && cur.credVersion !== spec.credVersion) this.retire(cur);   // rotated credentials: drain the old pool
      const pending = this.creating.get(spec.database);
      if (pending) { await pending.catch(() => {}); continue; }          // look again: the new pool, or create
      const p = this.create(spec, deadline);
      this.creating.set(spec.database, p);
      try { return await p; } finally { if (this.creating.get(spec.database) === p) this.creating.delete(spec.database); }
    }
  }

  private async create(spec: PoolSpec, deadline: number): Promise<Entry> {
    await this.makeRoom(deadline);     // reserves one pool slot
    try {
      const url = await spec.url();
      const sql = postgres(url, {
        max: this.limits.perTenant,
        idle_timeout: Math.ceil(this.limits.idleMs / 1000),
        max_lifetime: 30 * 60,
        connect_timeout: 10,
        queue_timeout: Math.ceil(this.limits.acquireTimeoutMs / 1000),
        onnotice: () => {},
        types: { bigint: postgres.BigInt },
        connection: { statement_timeout: this.limits.statementTimeoutMs, application_name: "jk-tenant" },
      });
      // refs 1: the creator's reference, taken in the same step as caching the pool
      const e: Entry = { key: spec.database, database: spec.database, credVersion: spec.credVersion, sql, refs: 1, lastUsed: Date.now(), closing: false };
      this.pools.set(spec.database, e);
      return e;
    } finally {
      this.reserved--;
    }
  }

  private liveCount() { let n = 0; for (const e of this.pools.values()) if (!e.closing) n++; return n + this.reserved; }

  /** Makes room for one more pool and reserves it: evicts the least recently used idle pool, or waits (until
   *  the deadline) for a busy one to become idle. Refuses with TENANT_POOL_SATURATED at the deadline. */
  private async makeRoom(deadline: number) {
    for (;;) {
      if (this.closed) throw new TenantUnavailable("TENANT_POOL_CLOSED");
      if (this.liveCount() < this.limits.maxPools) { this.reserved++; return; }
      const idle = [...this.pools.values()].filter((e) => !e.closing && e.refs === 0).sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (idle) { this.counters.evictions++; this.retire(idle); continue; }
      const left = deadline - Date.now();
      if (left <= 0 || !(await this.waitForRoom(left))) {
        this.counters.saturationEvents++;
        throw new TenantUnavailable("TENANT_POOL_SATURATED", this.limits.acquireTimeoutMs);
      }
    }
  }

  private waitForRoom(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const wake = () => { clearTimeout(timer); this.roomWaiters.delete(wake); resolve(true); };
      const timer = setTimeout(() => { this.roomWaiters.delete(wake); resolve(false); }, ms);
      this.roomWaiters.add(wake);
    });
  }

  private wakeRoomWaiters() { for (const w of [...this.roomWaiters]) w(); }

  private retire(e: Entry) {
    if (this.pools.get(e.key) === e) this.pools.delete(e.key);
    if (!e.closing) this.counters.retirements++;
    e.closing = true;
    if (e.refs === 0) void this.close(e);
    this.wakeRoomWaiters();          // a slot is free (the pool left the cache)
  }

  private async close(e: Entry) {
    await e.sql.end({ timeout: 5 }).catch(() => {});
  }

  /** Closes pools idle for longer than idleMs. Never touches a pool with work in flight. */
  async evictIdle(now = Date.now()) {
    for (const e of [...this.pools.values()]) {
      if (e.refs === 0 && now - e.lastUsed >= this.limits.idleMs) { this.counters.evictions++; this.retire(e); }
    }
    for (const [db, f] of this.failures) if (f.until < now - 600_000) this.failures.delete(db);
  }

  /** Drops the pool of one household (credential rotation, registry change, membership-sensitive reset). */
  invalidate(database: string) {
    const e = this.pools.get(database);
    if (e) this.retire(e);
    this.failures.delete(database);
  }

  stats(): PoolStats {
    const live = [...this.pools.values()];
    return {
      cachedPools: live.length, activePools: live.filter((e) => e.refs > 0).length, idlePools: live.filter((e) => e.refs === 0).length,
      inFlight: this.sem.inFlight, waiting: this.sem.waiting, waitingForPool: this.roomWaiters.size, limits: this.limits, ...this.counters,
      backoffTenants: [...this.failures.values()].filter((f) => f.until > Date.now()).length,
    };
  }

  /** Application shutdown: refuse new work, wait for nothing in flight longer than 5 s, close everything. */
  async shutdown() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.wakeRoomWaiters();
    await Promise.all([...this.pools.values()].map((e) => { this.pools.delete(e.key); e.closing = true; return this.close(e); }));
  }
}

/** Failures to reach or keep a household database (as opposed to errors in a query). Phase 5.1 added
 *  55000 (database not accepting connections, e.g. closed for maintenance), 53300 (too many connections),
 *  57P02 (crash shutdown) and the whole 08 class (connection exceptions). */
export function isConnectionError(e: unknown) {
  const code = (e as { code?: string })?.code;
  if (typeof code !== "string") return false;
  return code === "ECONNREFUSED" || code === "ECONNRESET" || code === "CONNECT_TIMEOUT" || code === "CONNECTION_CLOSED"
    || code === "CONNECTION_ENDED" || code === "CONNECTION_DESTROYED" || code === "57P01" || code === "57P02" || code === "57P03"
    || code === "3D000" || code === "28P01" || code === "28000" || code === "55000" || code === "53300" || /^08[0-9A-Z]{3}$/.test(code);
}

const g = globalThis as unknown as { __jkTenantPools?: TenantPoolManager };
/** Process-wide manager (survives Next.js development hot reload, like db()). */
export function tenantPools(): TenantPoolManager {
  if (!g.__jkTenantPools) g.__jkTenantPools = new TenantPoolManager();
  return g.__jkTenantPools;
}
/** Tests and the CLI replace the singleton to apply specific limits. */
export function setTenantPools(m: TenantPoolManager | undefined) { g.__jkTenantPools = m; }
