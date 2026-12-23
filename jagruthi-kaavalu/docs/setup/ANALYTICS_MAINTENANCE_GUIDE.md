# Analytics maintenance guide (hourly rollups, backfill, retention)

All commands connect with `MAINTENANCE_DATABASE_URL` (the `jk_worker` login), else `DATABASE_URL`, and
run every transaction as `jk_maintenance`. Using the `jk_app` login fails with a clear message: the web
application cannot run maintenance. Every run is recorded in `maintenance_runs` (shown on
`/system/health`). Logs contain counts only.

| Purpose | Command |
|---|---|
| Status (read-only) | `npm run analytics:rollup -- --status` |
| Process completed hours | `npm run analytics:rollup` (`--limit=200` hours per transaction, `--max-batches=100`) |
| Keep processing locally | `npm run analytics:rollup -- --watch --interval-s=300` |
| One-time history backfill | `npm run analytics:rollup -- --backfill [--window-hours=24] [--max-windows=31]` (resumable; rerun until `complete: true`) |
| Preview a backfill | `npm run analytics:rollup -- --backfill --dry-run` |
| Reprocess a period | `npm run analytics:rollup -- --reprocess --from=2026-11-01 --to=2026-11-30 [--device=<uuid>] [--dry-run]` |
| Validate stored hours | `npm run analytics:rollup -- --validate --from=2026-11-01 --to=2026-11-30` (exit code 2 on mismatch) |
| Retention preview | `npm run analytics:rollup -- --retention --dry-run [--days=30] [--rollup-days=400]` |
| Retention | `npm run analytics:rollup -- --retention` |

## Scheduling

Locally: keep a terminal with `--watch`, or a Windows Task Scheduler entry every 15 minutes. In a
future deployment: any free scheduler that runs a command (GitHub Actions cron, a container cron). Do
**not** run it inside a serverless request handler: it must not depend on a request staying alive.

If maintenance does not run, nothing breaks: analytics read pending hours from raw readings (slower),
the console shows "awaiting processing", and insight `rollup_stale` appears. Emergency detection,
alerts and shut-off never depend on it.

## Retention policy

| Data | Kept | Rule |
|---|---|---|
| Raw household readings | 30 days (`--days`, min 7) | deleted only when the hour is summarised, unmarked and backfilled; never newer than 7 days (row policy) |
| Readings of lab sessions marked "keep full resolution" | kept | unchanged |
| Unassigned (lab) readings | 30 days | unchanged |
| Hourly summaries | 400 days (`--rollup-days`, min 90) | batch deletes |
| Simulation sessions, rate limits | existing rules (`purge_old_readings`) | unchanged |
| Audit records | 365 days, minimum 180 (`purge_audit_logs`) | unchanged, append-only otherwise |
| Incidents, commands, notification logs, research export records | not purged automatically | unchanged (documented in `DATA_RETENTION.md`) |

Raw retention was **not** shortened in Phase 4. Reports for periods older than the raw retention would
use summaries only; current reports are limited to 31 days, inside retention.
