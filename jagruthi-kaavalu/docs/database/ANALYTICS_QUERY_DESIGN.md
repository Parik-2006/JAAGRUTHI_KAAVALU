# Household analytics — query design, indexes and benchmark

How the Phase 3 analytics queries are built, what the benchmark measured, which changes the
measurements led to, and what is still slow. Metric definitions are in
[`ANALYTICS_METRIC_DEFINITIONS.md`](ANALYTICS_METRIC_DEFINITIONS.md).

## Query principles

- Every analytics query runs through `asUser()` as role `authenticated`, so RLS applies. The
  benchmark measures exactly this path, not a superuser shortcut.
- Every query is bounded by the reporting period (`sampled_at >= from and sampled_at < to`,
  or `started_at` / `requested_at` / `created_at`) and/or a `LIMIT`.
- Aggregation happens in PostgreSQL. The browser receives at most a few hundred rows
  (e.g. 31 day buckets for 30 days, 672 hourly buckets for 7 days, 96 quarter hours for 24 h).
- Bucket series are built with `generate_series` + `LEFT JOIN`, so empty buckets are explicit
  `null`s and charts break instead of joining across missing data.
- Day buckets are IST calendar days (`date_bin` origin `2000-01-01 00:00+05:30`).

## Queries

| Function (`src/lib/server/analytics/repository.ts`) | Shape | Index used |
|---|---|---|
| `sensorSeries` | one `GROUP BY date_bin(bucket)` with min/max/sum/count per sensor, `generate_series` join; period totals derived from the bucket sums; two `ORDER BY sampled_at DESC LIMIT 1` lookups for the latest valid readings | `sensor_readings_device_time (device_id, sampled_at desc)` for the lookups; the 30-day aggregate reads most of the device's rows (sequential scan chosen by the planner) |
| `coverage` | one `lead()` window over the period's readings + one `GROUP BY` IST day, in `float8` epoch seconds; gaps collected per day with `array_agg ... FILTER` | as above |
| `alertsInRange` | period filter + correlated `min(acknowledged_at)` | `alert_events (household_id, started_at desc)`, `alert_acknowledgements` primary key |
| `notificationOutcomes` | join to alerts in the period, `GROUP BY channel, status, detail` | `alert_events (household_id, started_at)`, `notification_logs` unique `(alert_id, user_id, channel)` |
| `commandsInRange` | period filter + `LATERAL` latest device report | `device_commands (household_id, requested_at desc)` |
| `activityPage` | keyset `(created_at, id) < cursor`, `LIMIT 31` | `audit_logs (household_id, created_at desc)` / `(created_at desc)` |

## Benchmark

`scripts/bench-analytics.ts` creates the isolated database **`jk_analytics_bench`** on the
local server (refuses non-local hosts; never touches `jk_dev`), applies all migrations, seeds
synthetic data, measures the real service functions (2 warm-ups, then the median of 7 runs),
prints `EXPLAIN (ANALYZE, BUFFERS)` plans as role `authenticated`, and drops the database.

```powershell
node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-analytics.ts --profile --plans
node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-analytics.ts --rate=2.5 --profile   # firmware rate, ~1.2M rows
```

**Data (default `--rate=10`):** household A: one physical device, a reading every 10 s for 30
days with a ~4.5 h gap once a week and 1 in 400 readings with an invalid MQ-6 (≈ 252,600 rows);
household B (noise): 150,000 readings; 20 practice sessions × 1,000 practice readings; 240
resolved alerts with acknowledgements and notification logs; 5,000 audit rows. Total
**402,632 sensor readings**.

**Hardware:** 13th Gen Intel Core i5-1345U (12 logical CPUs), 15.6 GiB RAM, Windows 11
(10.0.26300), Node 24.20.0, PostgreSQL 16.16 (local, default configuration). Synthetic data.

### Results (median of 7 runs, ms)

| Measurement | Initial implementation | After RLS rewrite (0008) | **Final** |
|---|---:|---:|---:|
| `householdAnalytics` 24 h | 3,056 | 261 | **72** |
| `householdAnalytics` 7 d | 20,681 | 2,235 | **472** |
| `householdAnalytics` 30 d | not measured (aborted) | 15,425 | **1,714** |
| `householdAnalytics` 30 d, practice | — | 51 | **58** |
| activity, first page / security filter | — | 2.4 / 2.5 | **4.4 / 5.1** |
| CSV readings, 24 h (8,640 rows) | — | — | **93** |
| CSV alerts, 30 d | — | — | **15** |
| CSV readings, 7 d (~60k rows) | — | — | **413 `EXPORT_TOO_LARGE`** (50k cap, as designed) |

Profile of the 30-day physical analytics (per query, ms):

| Query | After 0008 | Final |
|---|---:|---:|
| sensor buckets | 1,141 | 1,507 (buckets **and** summary, one pass) |
| sensor summary | 846 | (merged into the line above) |
| coverage totals and gaps | 3,672 | 1,250 (totals, gaps **and** per day, one pass) |
| daily coverage | 9,133 | (merged into the line above) |
| alerts / notifications / commands | 40 / 20 / 7 | 32 / 7 / 7 |

The final total (1.7 s) is lower than the sum of the parts because the sensor series and
coverage run as parallel transactions.

### What the measurements showed, and the changes they led to

1. **Per-row RLS function calls (20.7 s → 2.2 s for 7 days).** Policies such as
   `using (is_household_member(household_id) or is_system_admin())` call `SECURITY DEFINER` SQL
   functions, which PostgreSQL cannot inline, once per row on every scan. Because an account
   belongs to at most one household (`household_members.user_id` is `UNIQUE`),
   `is_household_member(h)` is equivalent to `h = current_household_id()`. Migration
   `20261130000008_phase3_rls_performance.sql` re-creates eight read policies (readings, alerts,
   acknowledgements, commands, command reports, notification logs, audit logs, practice readings)
   as `household_id = (select current_household_id())`, which the planner evaluates once
   (`InitPlan`). Who can read what is unchanged. The Phase 2 isolation and restricted-role
   tests, and the Phase 3 isolation tests, pass against the new policies.
2. **Coverage queries (12.8 s → 1.25 s for 30 days).** The first version used three queries:
   totals, gaps, and per-day coverage. The per-day query joined every coverage segment to every
   day (30 × 252k). A first rewrite into one query was still slow, at 5.3 s. Its plan showed
   6.3 s in a nested loop that computed `date_bin` and a `VALUES` lateral per row, plus
   `extract(epoch …)`, which returns `numeric` since PostgreSQL 14. The final version:
   - uses one `lead()` window and one `GROUP BY` day in `float8` epoch seconds (`date_part`);
   - sums the part of a segment that crosses midnight separately and moves it to the next day
     in TypeScript;
   - collects gaps with `array_agg … FILTER`;
   - sets `work_mem = 64MB` for that transaction only, so the window sort stays in memory
     (`external merge, Disk: 6.4 MB` → `quicksort, Memory: 18 MB`).
3. **One aggregation pass for the sensor series.** The period summary is now derived from the
   per-bucket sums and counts instead of a second full scan. Temperature and humidity (`numeric`
   columns) are cast to `float8` before aggregating.
4. **Parallel transactions.** The sensor series, the coverage and the small queries run in three
   concurrent `asUser()` transactions, each with RLS. The pool size is 5 by default
   (`DB_POOL_MAX`).

### Index decisions

| Index | Decision | Evidence |
|---|---|---|
| `simulation_readings (device_id, sampled_at)` | **added** (migration 0008) | Latest practice reading: top-N sort over a sequential scan, 17.8 ms, becomes a backward index scan, 6.3 ms; the lookup no longer grows with practice history. The 30-day practice aggregation is unchanged (sequential scan of 20k rows, ~45 ms either way). |
| new index on `sensor_readings` | not added | The existing `(device_id, sampled_at desc)` serves the period filter and latest-reading lookups. For 30 days, the planner reads most of the device's rows and correctly prefers a sequential scan. |
| `notification_logs (household_id, created_at)` | not added | Queries go through alerts in the period (index on `alert_events`) and the unique `(alert_id, …)` index; 7 ms. |
| `command_acknowledgements (command_id)` | not added | At most a few rows per command; `commandsInRange` takes 7 ms. |

### At the firmware's real data rate (not re-verified after the final changes)

The firmware samples every 2.5 s and the server stores every sample, so a month holds about
**1 million readings per device**. A run at `--rate=2.5` (1,160,536 readings in total;
1,010,394 in household A's 30-day window) was measured **with an intermediate version**: after
the RLS rewrite and the merged sensor series, but before single-pass coverage and parallel
transactions.

| Measurement (intermediate code) | ms |
|---|---:|
| 24 h | 427 |
| 7 d | 2,741 |
| 30 d | 14,651 |
| 30 d sensor series / coverage | 5,058 / 10,279 |

The re-run with the final code was stopped by Claude Code because the machine was low on
memory while seeding about 1.2 M rows. The project owner chose not to repeat it. The
cost is roughly linear in readings, so the final code should take about **4×** the 10 s
figures (about 2 s for 7 days and 6–7 s for 30 days). **This is an estimate, not a
measurement.**

### Remaining risk and the Phase 4 option

A 30-day view at the firmware rate is still slow, measured in seconds rather than
milliseconds, because every request reads every raw reading in the period. The scalable fix is
an **hourly rollup** per device, with min/max/sum/count per sensor, covered seconds, and the
first and last reading time of each hour, so that coverage can be joined across hour
boundaries. It would be maintained incrementally at ingestion and recomputed for hours that
receive late uploads. That is a schema and ingestion change, so it is left for Phase 4. The
24-hour and 7-day views, which the Overview uses, are within interactive limits at the 10 s
rate.
