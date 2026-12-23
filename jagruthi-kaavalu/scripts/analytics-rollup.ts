/* Phase 4 analytics maintenance: hourly rollups, backfill, reprocessing, validation, retention.
 *
 *   npm run analytics:rollup                          process complete dirty hours (bounded batches)
 *   npm run analytics:rollup -- --status              show queue, backfill and last runs (read-only)
 *   npm run analytics:rollup -- --backfill [--window-hours=24] [--max-windows=31] [--dry-run]
 *   npm run analytics:rollup -- --reprocess --from=2026-11-01 --to=2026-11-30 [--device=<uuid>] [--dry-run]
 *   npm run analytics:rollup -- --validate --from=2026-11-01 --to=2026-11-30 [--device=<uuid>]
 *   npm run analytics:rollup -- --retention [--days=30] [--rollup-days=400] [--dry-run]
 *   npm run analytics:rollup -- --watch [--interval-s=300]   keep running (local / a free scheduler)
 *   common: [--limit=200] hours per batch, [--max-batches=100]
 *
 * Connection: MAINTENANCE_DATABASE_URL (the jk_worker login), else DATABASE_URL. Every transaction
 * runs as the restricted role jk_maintenance (SET LOCAL ROLE), never as a superuser. Logs contain
 * counts only: no household names, people or sensor values. Emergency detection, alerts and
 * device commands never depend on this process. */
import postgres from "postgres";
import { loadEnv } from "./env";

type Sql = postgres.Sql;
type Opts = Record<string, string | boolean>;

export const ROLE = "jk_maintenance";

async function asMaintenance<T>(sql: Sql, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => { await tx.unsafe(`set local role ${ROLE}`); return fn(tx); }) as Promise<T>;
}

async function startRun(sql: Sql, task: string, details: object = {}) {
  const [r] = await asMaintenance(sql, (tx) => tx`insert into public.maintenance_runs (task, details) values (${task}, ${tx.json(details as never)}) returning id`);
  return Number(r!.id);
}
async function endRun(sql: Sql, id: number, status: "ok" | "failed" | "dry_run", items: number, details: object = {}, error?: string) {
  await asMaintenance(sql, (tx) => tx`update public.maintenance_runs set finished_at = now(), status = ${status}, items = ${items},
    details = details || ${tx.json(details as never)}, error = ${error ? error.slice(0, 500) : null} where id = ${id}`);
}

/** Drains complete dirty hours in bounded transactions (one per batch). Safe to run concurrently
 *  with ingestion and with another worker (SKIP LOCKED). */
export async function processDirty(sql: Sql, o: { limit?: number; maxBatches?: number; log?: (s: string) => void } = {}) {
  const limit = o.limit ?? 200, maxBatches = o.maxBatches ?? 100, log = o.log ?? (() => {});
  const run = await startRun(sql, "rollup", { limit, maxBatches });
  let total = 0, upserted = 0, emptied = 0, skipped = 0, batches = 0, windowMarks = 0;
  try {
    windowMarks = Number((await asMaintenance(sql, (tx) => tx`select public.rollup_mark_window_changes(1000) n`))[0]!.n);
    for (; batches < maxBatches; batches++) {
      const [b] = await asMaintenance(sql, (tx) => tx`select * from public.rollup_process_batch(${limit})`);
      total += b!.processed; upserted += b!.upserted; emptied += b!.emptied; skipped += b!.skipped_purged;
      if (b!.processed === 0) break;
      log(`batch ${batches + 1}: ${b!.processed} hours (${b!.upserted} summaries written, ${b!.emptied} emptied)`);
    }
    await endRun(sql, run, "ok", total, { upserted, emptied, skipped_purged: skipped, batches, window_marks: windowMarks });
    return { processed: total, upserted, emptied, skippedPurged: skipped, batches, windowMarks };
  } catch (e) {
    await endRun(sql, run, "failed", total, { batches }, e instanceof Error ? e.message : String(e)).catch(() => {});
    throw e;
  }
}

/** Enqueues pre-Phase-4 history one window at a time (walking backwards), processing each window
 *  before enqueuing the next, so memory and queue size stay bounded. Resumable: progress is stored
 *  in rollup_state. */
export async function backfill(sql: Sql, o: { windowHours?: number; maxWindows?: number; dryRun?: boolean; limit?: number; log?: (s: string) => void } = {}) {
  const windowHours = o.windowHours ?? 24, maxWindows = o.maxWindows ?? 31, log = o.log ?? (() => {});
  const run = await startRun(sql, "backfill", { windowHours, maxWindows, dryRun: !!o.dryRun });
  let hours = 0, windows = 0, done = false;
  try {
    for (; windows < maxWindows; windows++) {
      const [w] = await asMaintenance(sql, (tx) => tx`select * from public.rollup_backfill_enqueue(make_interval(hours => ${windowHours}), ${!!o.dryRun})`);
      hours += w!.hours; done = w!.done;
      if (w!.window_from) log(`window ${new Date(w!.window_from).toISOString()} .. ${new Date(w!.window_to).toISOString()}: ${w!.hours} hours ${o.dryRun ? "would be enqueued" : "enqueued"}`);
      if (!o.dryRun) await processDirty(sql, { limit: o.limit, maxBatches: 1000 });
      if (done || o.dryRun) break;
    }
    await endRun(sql, run, o.dryRun ? "dry_run" : "ok", hours, { windows: windows + (done ? 0 : 0), complete: done });
    return { hours, windows, complete: done };
  } catch (e) {
    await endRun(sql, run, "failed", hours, {}, e instanceof Error ? e.message : String(e)).catch(() => {});
    throw e;
  }
}

export async function reprocess(sql: Sql, o: { from: Date; to: Date; device?: string | null; dryRun?: boolean }) {
  const run = await startRun(sql, "reprocess", { from: o.from.toISOString(), to: o.to.toISOString(), device: o.device ? "selected" : "all", dryRun: !!o.dryRun });
  const [r] = await asMaintenance(sql, (tx) => tx`select public.rollup_reprocess(${o.from}, ${o.to}, ${o.device ?? null}, ${!!o.dryRun}) n`);
  await endRun(sql, run, o.dryRun ? "dry_run" : "ok", Number(r!.n));
  return Number(r!.n);
}

/** Recomputes stored, clean hours from raw readings and compares every stored column. Read-only. */
export async function validate(sql: Sql, o: { from: Date; to: Date; device?: string | null; sample?: number }) {
  const run = await startRun(sql, "validate", { from: o.from.toISOString(), to: o.to.toISOString() });
  const rows = await asMaintenance(sql, (tx) => tx`
    with h as (
      select h.* from public.sensor_hourly h
       where h.hour_start >= ${o.from} and h.hour_start < ${o.to} and (${o.device ?? null}::uuid is null or h.device_id = ${o.device ?? null}::uuid)
         and not exists (select 1 from public.sensor_hourly_dirty d where d.device_id = h.device_id and d.household_id = h.household_id and d.hour_start = h.hour_start)
       order by random() limit ${o.sample ?? 500})
    select count(*)::int checked,
      count(*) filter (where s.hour_start is null or (h.readings, h.valid_gas, h.device_test, h.mq6_min, h.mq6_max, h.mq6_sum, h.mq6_n, h.mq2_min, h.mq2_max, h.mq2_sum, h.mq2_n,
          h.t_min, h.t_max, h.t_sum, h.t_n, h.h_min, h.h_max, h.h_sum, h.h_n, h.first_at, h.last_at, h.last_ok)
        is distinct from (s.readings, s.valid_gas, s.device_test, s.mq6_min, s.mq6_max, s.mq6_sum, s.mq6_n, s.mq2_min, s.mq2_max, s.mq2_sum, s.mq2_n,
          s.t_min, s.t_max, s.t_sum, s.t_n, s.h_min, s.h_max, s.h_sum, s.h_n, s.first_at, s.last_at, coalesce(s.last_ok, false))
        or abs(h.connected_s - s.connected_s) > 1e-6 or abs(h.monitored_s - s.monitored_s) > 1e-6 or h.gaps <> s.gaps)::int mismatched
    from h left join lateral public.sensor_hour_summaries(h.device_id, h.household_id, h.hour_start, h.hour_start + interval '1 hour', h.evidence_window_s) s on true`);
  const { checked, mismatched } = rows[0] as { checked: number; mismatched: number };
  await endRun(sql, run, mismatched ? "failed" : "ok", checked, { mismatched }, mismatched ? `${mismatched} stored hours differ from raw` : undefined);
  return { checked, mismatched };
}

/** Raw retention (only summarised hours) and rollup retention, in bounded batches. */
export async function retention(sql: Sql, o: { days?: number; rollupDays?: number; dryRun?: boolean; batch?: number; maxBatches?: number }) {
  const days = o.days ?? 30, rollupDays = o.rollupDays ?? 400, batch = o.batch ?? 50_000, maxBatches = o.maxBatches ?? 100;
  const run = await startRun(sql, "retention", { days, rollupDays, dryRun: !!o.dryRun });
  let deleted = 0, rollupsDeleted = 0, eligible = 0, blocked = 0;
  try {
    for (let i = 0; i < maxBatches; i++) {
      const [r] = await asMaintenance(sql, (tx) => tx`select * from public.purge_raw_telemetry(${days}, ${batch}, ${!!o.dryRun})`);
      if (i === 0) { eligible = Number(r!.eligible); blocked = Number(r!.blocked_unsummarised); }
      deleted += Number(r!.deleted);
      if (o.dryRun || Number(r!.deleted) < batch) break;
    }
    for (let i = 0; i < maxBatches; i++) {
      const [r] = await asMaintenance(sql, (tx) => tx`select public.purge_hourly_rollups(${rollupDays}, ${batch}, ${!!o.dryRun}) n`);
      rollupsDeleted += Number(r!.n);
      if (o.dryRun || Number(r!.n) < batch) break;
    }
    if (!o.dryRun) {
      await asMaintenance(sql, (tx) => tx`insert into public.audit_logs (actor_type, action, target_type, details)
        values ('system', 'maintenance.retention', 'sensor_readings', ${tx.json({ deleted, rollups_deleted: rollupsDeleted, days, rollup_days: rollupDays, blocked_unsummarised: blocked })})`);
    }
    await endRun(sql, run, o.dryRun ? "dry_run" : "ok", deleted, { eligible, blocked_unsummarised: blocked, rollups_deleted: rollupsDeleted });
    return { eligible, deleted, blockedUnsummarised: blocked, rollupsDeleted };
  } catch (e) {
    await endRun(sql, run, "failed", deleted, {}, e instanceof Error ? e.message : String(e)).catch(() => {});
    throw e;
  }
}

export async function status(sql: Sql) {
  return asMaintenance(sql, async (tx) => {
    const [q] = await tx`select count(*)::int dirty, count(*) filter (where hour_start + interval '1 hour' <= now())::int ready,
        min(hour_start) oldest, count(*) filter (where reason = 'late')::int late from public.sensor_hourly_dirty`;
    const [st] = await tx`select backfill_boundary, backfill_enqueued_from::text enqueued_from, raw_purged_before from public.rollup_state where id = 1`;
    const [h] = await tx`select count(*)::int rows, min(hour_start) first, max(hour_start) last from public.sensor_hourly`;
    const runs = await tx`select distinct on (task) task, status, started_at, finished_at, items from public.maintenance_runs order by task, started_at desc`;
    return { queue: q, state: st, rollups: h, lastRuns: runs };
  });
}

const parse = (argv: string[]): Opts => Object.fromEntries(argv.filter((a) => a.startsWith("--")).map((a) => {
  const [k, ...v] = a.slice(2).split("=");
  return [k!, v.length ? v.join("=") : true];
}));
const int = (o: Opts, k: string, d: number) => (typeof o[k] === "string" ? Math.max(1, Number.parseInt(o[k] as string, 10) || d) : d);
const day = (s: unknown) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("dates must be YYYY-MM-DD (IST calendar days)");
  return new Date(`${s}T00:00:00+05:30`);
};

if (process.argv[1]?.endsWith("analytics-rollup.ts")) {
  loadEnv();
  const o = parse(process.argv.slice(2));
  const url = process.env.MAINTENANCE_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("MAINTENANCE_DATABASE_URL or DATABASE_URL must be set");
  const sql = postgres(url, { max: 1, onnotice: () => {}, idle_timeout: 20 });
  const log = (s: string) => console.log(`[${new Date().toISOString()}] ${s}`);
  const once = async () => {
    if (o.status) { console.log(JSON.stringify(await status(sql), null, 2)); return; }
    if (o.backfill) { log(JSON.stringify(await backfill(sql, { windowHours: int(o, "window-hours", 24), maxWindows: int(o, "max-windows", 31), dryRun: !!o["dry-run"], limit: int(o, "limit", 200), log }))); return; }
    if (o.reprocess) { log(`hours marked: ${await reprocess(sql, { from: day(o.from), to: new Date(day(o.to).getTime() + 86_400_000), device: (o.device as string) ?? null, dryRun: !!o["dry-run"] })}`); if (!o["dry-run"]) log(JSON.stringify(await processDirty(sql, { limit: int(o, "limit", 200), maxBatches: int(o, "max-batches", 100), log }))); return; }
    if (o.validate) { const r = await validate(sql, { from: day(o.from), to: new Date(day(o.to).getTime() + 86_400_000), device: (o.device as string) ?? null }); log(JSON.stringify(r)); if (r.mismatched) process.exitCode = 2; return; }
    if (o.retention) { log(JSON.stringify(await retention(sql, { days: int(o, "days", 30), rollupDays: int(o, "rollup-days", 400), dryRun: !!o["dry-run"] }))); return; }
    log(JSON.stringify(await processDirty(sql, { limit: int(o, "limit", 200), maxBatches: int(o, "max-batches", 100), log })));
  };
  const main = async () => {
    try {
      if (!o.watch) return await once();
      const every = int(o, "interval-s", 300) * 1000;
      log(`watch mode: processing every ${every / 1000} s (Ctrl+C to stop)`);
      for (;;) {
        try { await once(); } catch (e) { log(`run failed: ${e instanceof Error ? e.message : e}`); }
        await new Promise((r) => setTimeout(r, every));
      }
    } finally { await sql.end(); }
  };
  main().catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(msg.includes("permission denied to set role") || msg.includes("must be member")
      ? `cannot assume ${ROLE}: connect with the jk_worker login (MAINTENANCE_DATABASE_URL), see docs/setup/ANALYTICS_MAINTENANCE_GUIDE.md` : msg);
    process.exit(1);
  });
}
