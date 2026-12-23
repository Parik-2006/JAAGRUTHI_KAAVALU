# Database performance benchmarks (Phase 4)

Raw results: [`benchmarks/phase4-rollup-benchmark.json`](benchmarks/phase4-rollup-benchmark.json)
(includes `EXPLAIN (ANALYZE, BUFFERS)` plans). Script: `scripts/bench-rollups.ts`.

## Method

* Isolated database `jk_bench_p4` on the local server (dropped afterwards, with its throwaway logins);
  nothing else used PostgreSQL during the final run.
* The **real** analytics service (`householdAnalytics`) through the restricted login `jk_app_bench`
  (role `authenticated`, RLS on). "Raw" = `ANALYTICS_ROLLUPS=off` (Phase 3 path); "hybrid" = on. Same
  data, same code, same machine.
* Each figure: one first call on fresh connections, one warm-up, then 9 timed runs (5 for raw C 30 d):
  median and p95. **Caches were not flushed** (PostgreSQL was not restarted): "first" is not a cold-disk
  measurement.
* Data seeded server-side, one day (34,560 rows at 2.5 s) per statement — the Phase 3 single 1.2 M-row
  statement was what exhausted memory.
* Host: 13th Gen Intel Core i5-1345U (12 logical CPUs), 15.6 GiB RAM (≈ 3 GiB free), Windows 11,
  PostgreSQL 16.16, Node 24.20.

## Datasets

| Scenario | Households / devices | Interval | Days | Readings |
|---|---|---|---|---|
| A small | 1 / 1 | 2.5 s | 1 | 34,560 |
| B previous rate (stored as pre-Phase-4 history, used for backfill) | 1 / 1 | 10 s | 30 | 259,200 |
| C firmware rate | 1 / 1 | 2.5 s | 30 | **1,036,800** |
| D multi-household | 8 / 8 (+2 never reported, 1 unpaired, 1 practice) | 10 s, various outages | 7 | ≈ 403,000 |
| Total | 14 households, 15 devices | | | 1,733,760 |

## Household analytics latency (ms, median / p95)

| Scenario | Period | Raw (Phase 3 path) | Hybrid (Phase 4) | Hourly rows / raw-hours read |
|---|---|---|---|---|
| A | 24 h | 228 / 292 | 219 / 271 | 15-min buckets: series raw by design |
| B (10 s) | 24 h | 72 / 83 | 75 / 104 | series raw by design |
| B (10 s) | 7 d | 443 / 483 | **40 / 49** | |
| B (10 s) | 30 d | 1,711 / 1,806 | **60 / 165** | |
| C (2.5 s) | 24 h | 218 / 228 | 232 / 277 | series raw by design |
| C (2.5 s) | 7 d | 1,630 / 1,795 | **50 / 71** | |
| C (2.5 s) | 30 d | **8,438 / 8,618** | **68 / 84** | 719 from summaries, 2 hours raw |
| D (8 households) | 7 d | 384 (median of medians) | 33 | |
| C, before any processing (all hours pending → raw fallback) | 30 d | — | 11,204 | fallback is ≈ 33 % slower than the Phase 3 path |

Targets: 7-day below 500 ms — **met** (50 ms at 2.5 s). 30-day below 1–2 s for one device at the
firmware rate — **met** (68 ms). Phase 3.1's 14.7 s figure was measured on intermediate code; the final
Phase 3 path measures 8.4 s here.

Equivalence on this data (both paths, same fixed period, full `sensor` and `coverage` objects): **equal
for all 7 comparisons**. Worker validation: 2,000 stored hours recomputed from raw, **0 mismatches**.

## Maintenance

| Operation | Work | Time |
|---|---|---|
| Rollup worker, all marked hours (A, C, D) | 2,083 hours, 5 batches of ≤ 500 | 15.4 s (≈ 7 ms/hour) |
| Backfill of scenario B (unmarked history) | 731 hours, 30 one-day windows | 80.0 s |
| Seeding (for reference) | 34,560 rows/statement | median 5.4 s per day-chunk incl. trigger |

## Ingestion impact

300 single-reading inserts as `jk_service` (the ingestion path inserts one statement per reading):

| Trigger | Median | p95 |
|---|---|---|
| on | 4.5 ms | 7.1 ms |
| off | 4.7 ms | 6.7 ms |
| on again | 4.7 ms | 6.9 ms |

No measurable difference at this resolution (run-to-run noise is larger than the trigger cost).

## Storage and response size

| | Rows | Size |
|---|---|---|
| `sensor_readings` (with indexes) | 1,734,690 | 523 MB |
| `sensor_hourly` | 2,803 | 1.18 MB (**0.23 %** of raw) |
| `sensor_hourly_dirty` (after processing) | — | 0.84 MB (dead rows until vacuum) |

The 30-day analytics JSON for scenario C is 12.6 kB.

## Plans (scenario C)

* Summary fetch for 30 days: index scan on the primary key, ≈ 720 rows.
* Current/partial hour: `sensor_hour_summaries` over one hour via `sensor_readings_device_time`.

## Not measured

Cold-disk latency (would need a server restart), concurrency (many simultaneous users), Supabase-hosted
latency, real ESP32 traffic.
