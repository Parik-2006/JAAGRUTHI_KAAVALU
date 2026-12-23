# Hourly aggregation schema (migration 0011)

## `public.sensor_hourly`

One row per (device, household of the readings, IST hour) **with at least one reading**. An hour
without readings has no row; such an hour counts as "no readings" only when the planner knows it was
processed (see §4), never by default.

| Column | Type | Meaning |
|---|---|---|
| `device_id`, `household_id`, `hour_start` | uuid, uuid, timestamptz | primary key; `hour_start` on an IST hour boundary (check) |
| `readings` | int > 0 | all readings in the hour |
| `valid_gas` | int | readings with MQ-6 **and** MQ-2 valid |
| `device_test` | int | `data_source = 'REAL_DURING_SOFTWARE_SIM'` |
| `mq6_min/max/sum/n`, `mq2_…` | int/int/bigint/int | over readings whose sensor was valid; NULL statistics when `n = 0` |
| `t_min/max` numeric(5,2), `t_sum` numeric(14,2), `t_n` | | DHT22-valid, non-null temperatures (raw °C) |
| `h_…` | | same for relative humidity (raw %) |
| `first_at`, `last_at`, `last_ok` | | first and last reading; whether both gas sensors were valid at the last |
| `evidence_window_s` | int | G used for the coverage columns |
| `connected_s`, `monitored_s` | float8 | coverage of pairs of readings **inside** the hour |
| `gaps` | jsonb `[[start_epoch, end_epoch], …]` | uncovered stretches ≥ 1 s inside the hour |
| `aggregation_version`, `computed_at` | | provenance |

Integrity: checks on counts (`0 ≤ x ≤ readings`), NULL-when-empty statistics, `first_at ≤ last_at`
inside the hour, `0 ≤ monitored_s ≤ connected_s ≤ 3600`, IST alignment. Foreign keys cascade with the
device and household. No raw units are converted: gas values are 12-bit ADC counts, not ppm.

Indexes: primary key (device lookups by period), `(household_id, hour_start)`, `(hour_start)`.

## `public.sensor_hourly_dirty`

`(device_id, household_id, hour_start)` primary key, `generation` (incremented on each mark), `reason`
(`ingest`, `late`, `backfill`, `reprocess`, `window_change`), timestamps, `attempts`. No foreign key to
households (a household delete must never fail on a mark). Index `(hour_start)`.

## `public.rollup_state` (one row)

`backfill_boundary`, `backfill_enqueued_from` (`-infinity` when complete), `raw_purged_before`,
`aggregation_version`.

## `public.maintenance_runs`

Task, start/finish, status (`running`, `ok`, `failed`, `dry_run`), item count, safe details, truncated
error. Readable by system administrators.

## Functions

| Function | Security | Caller |
|---|---|---|
| `evidence_window_s(interval_ms)` | invoker, immutable | all |
| `sensor_readings_mark_dirty()` | definer (trigger) | ingestion |
| `sensor_hour_summaries(device, household, from, to, G, lo, hi)` | invoker (RLS applies) | worker, analytics service |
| `rollup_process_batch(limit)` | invoker | jk_maintenance |
| `rollup_mark_window_changes(limit)`, `rollup_backfill_enqueue(window, dry_run)`, `rollup_reprocess(from, to, device, dry_run)` | invoker | jk_maintenance |
| `purge_raw_telemetry(days, batch, dry_run)`, `purge_hourly_rollups(days, batch, dry_run)` | invoker | jk_maintenance |
| `purge_old_readings(days)` (existing, redefined) | definer, system administrators | console retention button |

## RLS

* `sensor_hourly`: household members read their own household (`household_id = current_household_id()`);
  system administrators have **no** direct access; `jk_maintenance` full.
* `sensor_hourly_dirty`: own household or system administrator (read); `jk_maintenance` full.
* `rollup_state`: readable by `authenticated` (no household data). `maintenance_runs`: system
  administrators.
* No client writes on any of them (tested).

## Storage

Measured in the benchmark: 2,803 hourly rows = 1.18 MB versus 523 MB of raw readings for 1.73 M
readings (0.23 %). See [`DATABASE_PERFORMANCE_BENCHMARKS.md`](DATABASE_PERFORMANCE_BENCHMARKS.md).
