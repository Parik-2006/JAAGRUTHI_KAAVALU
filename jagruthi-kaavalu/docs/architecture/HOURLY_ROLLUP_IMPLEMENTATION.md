# Hourly telemetry rollups: implementation (Phase 4)

Implements the Phase 3.1 design ([`PHASE4_HOURLY_ROLLUP_DESIGN.md`](PHASE4_HOURLY_ROLLUP_DESIGN.md)).
Schema: [`HOURLY_AGGREGATION_SCHEMA.md`](../database/HOURLY_AGGREGATION_SCHEMA.md). Metric
equivalence: [`AGGREGATION_METRIC_EQUIVALENCE.md`](../database/AGGREGATION_METRIC_EQUIVALENCE.md).
Operations: [`ANALYTICS_MAINTENANCE_GUIDE.md`](../setup/ANALYTICS_MAINTENANCE_GUIDE.md).

| Component | Location |
|---|---|
| Tables, trigger, summary function, worker, backfill, reprocess, retention | `supabase/migrations/20261202000011_phase4_hourly_rollups.sql` |
| Hour planning, coverage stitching, bucket merging (pure) | `src/lib/domain/rollup.ts` |
| Hybrid reads for household analytics | `src/lib/server/analytics/rollups.ts` |
| Maintenance CLI | `scripts/analytics-rollup.ts` (`npm run analytics:rollup`) |
| Benchmark | `scripts/bench-rollups.ts` |

## 1. Ingestion and marking

```mermaid
sequenceDiagram
  participant D as ESP32 / device API
  participant S as asService (jk_service)
  participant R as sensor_readings
  participant T as trigger (statement level, SECURITY DEFINER)
  participant Q as sensor_hourly_dirty
  D->>S: telemetry batch (bearer secret)
  S->>R: INSERT ... ON CONFLICT (device, boot, seq) DO NOTHING
  R->>T: AFTER INSERT, new rows only
  T->>Q: upsert (device, reading household, IST hour); generation += 1
  S->>S: alerts / notifications (same transaction as before)
```

* The hour key uses the household **on the reading row**, so ownership changes never move history.
* Duplicates rejected by the unique key never reach the trigger.
* A mark for a completed hour is labelled `late`.
* Alerts, notifications and valve commands do not read rollups: emergency handling never depends on
  aggregation. The trigger is one small upsert per statement (ingestion cost: see the benchmark).

## 2. Worker (dirty-hour processing)

```mermaid
flowchart TD
  A[claim up to N completed dirty hours<br/>FOR UPDATE SKIP LOCKED] --> B{household exists and<br/>hour not purged?}
  B -- no --> E[drop mark, keep any summary]
  B -- yes --> C[recompute the hour from raw<br/>sensor_hour_summaries, new snapshot]
  C --> D[upsert sensor_hourly; delete summary if the hour became empty]
  D --> F[delete exactly the claimed generations]
  F --> G[(commit: one transaction per batch)]
```

* **Recompute, never increment**: a summary is always rebuilt from raw, so a rerun gives the same row
  (idempotence test).
* **No lost readings**: marks are claimed with row locks; a concurrent ingestion that re-marks a
  claimed hour waits for the batch and then re-inserts its mark; the recompute runs in a later
  statement than the claim, so it sees every reading committed before the claim (concurrency test with
  an open ingestion transaction).
* **Interrupted runs** roll back completely; the marks stay and the next run retries (tested).
* **Bounded**: `--limit` hours per transaction (default 200, max 5000), each hour ≈ 1,440 rows at 2.5 s;
  the current hour is never processed.
* **Evidence window changes**: `rollup_mark_window_changes()` re-marks summaries whose stored G no longer
  matches the device's interval.

## 3. Backfill

Readings stored before migration 0011 were never marked. The migration records
`backfill_boundary` (the next IST hour) and, if household readings exist, sets
`backfill_enqueued_from = backfill_boundary` (nothing older is trusted). `--backfill` walks backwards
one window at a time: enqueue the window's hours that have **no summary yet**, process them, persist
progress, repeat. A fresh database (no readings) starts complete (`-infinity`).

```mermaid
flowchart LR
  S[rollup_state.backfill_enqueued_from] --> W[window w0..w1 = from - window .. from]
  W --> Q[mark hours without a summary]
  Q --> P[process marks]
  P --> U[from := w0, or -infinity when the earliest reading is reached]
  U --> S
```

* Resumable and idempotent: progress is in the database; marks are upserts.
* New readings during a backfill are marked by the trigger, so none can be missed.
* `--dry-run` reports the hours that would be enqueued and writes nothing; `--validate` recomputes a
  sample of stored hours from raw and compares every column.

## 4. Reads (household analytics)

```mermaid
flowchart TD
  R[period from, to] --> P[planHours]
  P -->|complete, clean, processed hours inside the period| H[(sensor_hourly)]
  P -->|partial edges, current hour, dirty hours,<br/>history not yet backfilled, G mismatch| RAW[sensor_hour_summaries on raw readings]
  H --> M[per-hour records]
  RAW --> M
  M --> B[bucketize: sums and counts per bucket]
  M --> C[stitchCoverage: links between hours, IST days, gaps]
```

An eligible hour without a stored row had no readings; anything not eligible is read raw. 15-minute
buckets (24-hour views) and practice data remain on the raw path. `ANALYTICS_ROLLUPS=off` restores the
Phase 3 path everywhere. The response carries `aggregation` (hours from summaries, hours read raw,
pending marks, backfill state).

## 5. Duplicate, late and out-of-order telemetry

| Case | Handling |
|---|---|
| Retransmission of the same sample | `(device_id, boot_id, sequence_number)` unique: dropped before marking. Equal values with a new sequence number are separate readings (tested). |
| Late reading (completed hour) | marked `late`; the hour is read raw until recomputed |
| Out-of-order inside a batch | ingestion sorts by sequence; summaries order by `(sampled_at, id)`, like the raw query |
| Reading that changes a neighbour's coverage | a reading at the start of hour H+1 shortens the evidence of H's last reading; the link between hours is computed at query time from `last_at`/`first_at`, so only H+1 is recomputed (tested in the equivalence run) |
| Missing or implausible device time | existing ingestion rules (`clock_suspect`, `time_from_uptime`); timestamps are at most 1 day old, so late data never reaches purged hours |
| Device reboot | new `boot_id`; sequence restarts without collisions |

Limitation: deduplication relies on the firmware's `(boot_id, sequence)`; a device that reuses a
`boot_id` after reflashing could collide. Exact deduplication beyond that is not claimed.

## 6. Retention interaction

Raw household readings older than the retention period are deleted only when their hour has a summary,
no pending mark, and lies inside backfilled history (`purge_raw_telemetry`, bounded batches, dry run).
`rollup_state.raw_purged_before` is then set, and the worker never recomputes hours before it (it would
otherwise overwrite a summary with partial data). The maintenance role cannot delete readings newer than
7 days whatever it requests (row policy).
