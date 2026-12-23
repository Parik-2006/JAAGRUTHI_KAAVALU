# Phase 4 design: hourly analytics rollups

**Status:** written in Phase 3.1; **implemented in Phase 4**, see
[`HOURLY_ROLLUP_IMPLEMENTATION.md`](HOURLY_ROLLUP_IMPLEMENTATION.md). Deviations from this design: the
key includes the reading's household; the dirty queue uses a generation counter and row locks (the
`do nothing` + delete sequence here could lose a reading); `source_max_id` was dropped (id order is not
commit order); practice data stays raw; backfill progress is a persisted horizon. This document is kept
as the historical design. The aim is to make long-period analytics independent of the raw reading
rate without changing any metric definition in
[`ANALYTICS_METRIC_DEFINITIONS.md`](../database/ANALYTICS_METRIC_DEFINITIONS.md).

## 1. Problem

Every analytics request reads all raw readings in the period (see
[`ANALYTICS_QUERY_DESIGN.md`](../database/ANALYTICS_QUERY_DESIGN.md)). The firmware stores a reading
every 2.5 s, which is about 34,560 per device per day and about 1.04 M in 30 days.

| Data rate | 30-day analytics | Status |
|---|---|---|
| 10 s readings (402k rows in the benchmark database) | 1.7 s | measured, final code |
| 2.5 s readings | 14.7 s | measured with an intermediate version; the final code was not re-measured (the run was stopped for low memory) |

An hourly rollup reduces a 30-day period to at most 720 rows per device.

## 2. Table

```sql
create table public.sensor_hourly (
  device_id     uuid        not null references public.devices(id) on delete cascade,
  household_id  uuid        not null references public.households(id) on delete cascade,
  hour_start    timestamptz not null,           -- date_bin('1 hour', sampled_at, '2000-01-01 00:00+05:30')
  source        text        not null check (source in ('physical', 'practice')),
  n             int not null, n_valid_gas int not null, n_test_mode int not null,
  mq6_min int, mq6_max int, mq6_sum bigint, mq6_n int,
  mq2_min int, mq2_max int, mq2_sum bigint, mq2_n int,
  t_min real, t_max real, t_sum double precision, t_n int,
  h_min real, h_max real, h_sum double precision, h_n int,
  -- coverage inside the hour, plus what is needed to join across hour boundaries
  first_t timestamptz, last_t timestamptz, last_ok boolean,
  connected_s double precision not null default 0,   -- segments that start AND end inside the hour
  monitored_s double precision not null default 0,
  gaps jsonb not null default '[]',                  -- internal gaps of at least 1 s: [[start, end], ...]
  computed_at timestamptz not null default now(),
  source_max_id bigint not null,                     -- highest raw reading id included (staleness check)
  primary key (device_id, hour_start, source)
);
create index on public.sensor_hourly (household_id, hour_start);
```

### Design notes

- **Weighted averages.** Store sums and counts, never averages, so periods combine exactly:
  `avg = Σsum / Σn`. Min and max combine with `min()` and `max()`.
- **Physical and practice data.** Kept apart in the `source` column (practice rows come from
  `simulation_readings`). The service reads only the source it already selects.
- **Missing data.** An hour with no readings has **no row**. The bucket series stays a
  `generate_series` left join, so gaps remain `null`, never zero.

## 3. Coverage across hour boundaries

A reading at time t covers `[t, min(next reading, t + G))`, and the next reading may be in a
later hour. Each hour therefore stores only the segments that start and end inside it, plus
`first_t`, `last_t` and `last_ok`. At query time, in hour order:

```
for consecutive non-empty hours h1 < h2:
  tail = [h1.last_t, min(h2.first_t, h1.last_t + G))    -- may cross one or more hour boundaries
  connected += |tail ∩ period|;  if h1.last_ok: monitored += |tail ∩ period|
  if h2.first_t - h1.last_t > G: gap [h1.last_t + G, h2.first_t)
```

Leading and trailing gaps, and the pairing boundary, are handled exactly as today. G depends on
the device's sample interval. If the interval changes, hours computed with the old G are
recomputed: G is stored per row, and a mismatch marks the row stale.

The acceptance test is comparison against the raw calculation (section 7).

## 4. Maintenance (idempotent recalculation)

- **Recompute, never increment.** A worker recomputes an hour from raw readings with
  `insert … on conflict (device_id, hour_start, source) do update`. Running it twice gives the
  same row.
- **Dirty hours.** Ingestion (`devices.ts`, already one transaction per batch) records the hours
  it touched, in `sensor_hourly_dirty (device_id, hour_start, source)`. This handles:
  - late and out-of-order uploads (batches after an outage): the old hour is marked dirty again;
  - duplicates: the raw table keeps rejecting duplicates on `(device_id, boot_id, sequence_number)`,
    and recomputation reads the deduplicated raw rows.
- **Current, incomplete hour.** Never rolled up. The service reads raw rows for
  `[last complete hour, now)`, which is at most one hour, roughly 1,440 rows at 2.5 s.
- **Bounded memory.** The worker processes at most N dirty hours per run, oldest first.
  Each hour is one `GROUP BY` over at most about 1,440 rows, with `work_mem` set per
  transaction.

## 5. Retention

Rollups are small (about 9k rows per device per year). Keep them for 1 year (configurable),
longer than raw readings (30 days, `purge_old_readings`). After raw data is purged, rollups are
the only record. The UI must then say "hourly summary only" for periods without raw data, and
the readings CSV must state which rows are summaries.

## 6. Security (RLS)

- `sensor_hourly` gets the same once-per-query policy as `sensor_readings`:
  `household_id = (select current_household_id()) or (select is_system_admin())`.
- No client writes. The worker runs as a dedicated database role, not the superuser
  (section 9), with INSERT/UPDATE on the rollup tables and SELECT on the raw tables only.

## 7. Migration and backfill

1. Forward migration: tables, policies, grants. Readers fall back to raw data while rollups are
   missing.
2. Backfill: mark every hour that has raw readings as dirty; the worker drains the queue in
   bounded batches.
3. Verification gate before switching reads: for each device, compare **every metric**
   (counts, min, max, averages, connected and monitored seconds, interruptions, gap list) from
   rollups against the current raw-data functions, over random periods including:
   - pairing hours and IST midnight;
   - an interval change;
   - late uploads.

   Any difference blocks the switch.
4. The service switches per period, using rollups for complete hours and raw data for the
   current hour, behind a configuration flag, so the raw path stays available as a fallback.

## 8. Tests required in Phase 4

- Unit: the boundary join (section 3) against `coverageFromTimes()` on hand-computed cases.
- Integration: rollup equals raw for:
  - an empty hour;
  - a full hour;
  - a gap across hours;
  - a gap longer than an hour;
  - late batches;
  - duplicates;
  - invalid gas readings;
  - practice data.
- Benchmark at the firmware rate (2.5 s): use a seed that fits in memory, or streaming inserts
  in chunks, because the 1.2 M-row seed was stopped for low memory in Phase 3.

## 9. Outstanding architectural risks (carried into Phase 4)

| Risk | Current state | Phase 4 direction |
|---|---|---|
| Superuser application connection | `asService()` uses the server's own database connection (superuser in local mode), so device ingestion, notification fan-out and auth bookkeeping bypass RLS by design. Analytics reads do not use it; Phase 3 used it only to write the export audit row. | A dedicated least-privilege role per purpose (ingestion, notifications, rollup worker, audit) with explicit grants; the superuser kept only for migrations. |
| Separate physical databases per household | Not implemented. Isolation is shared-schema PostgreSQL RLS (`docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`); repository functions take a transaction handle, so an adapter could route a household to its own database. | Only if required: a tenancy router plus per-household migration tooling, which is a significant operational change and out of Phase 3/3.1 scope. |
| Long-period performance at the firmware rate | 30 days measured at 14.7 s with intermediate code; the final code is not re-measured at that rate. | This document. |
