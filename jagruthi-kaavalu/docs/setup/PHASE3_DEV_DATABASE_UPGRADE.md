# Upgrading your development database to Phase 3 (non-destructive)

Phase 3 and 3.1 add three forward migrations. Nothing is dropped, reset or rewritten.

| Migration | What it does |
|---|---|
| `20261130000007_phase3_household_analytics.sql` | adds `household_notification_readiness(uuid)` (administrator only; counts and booleans) |
| `20261130000008_phase3_rls_performance.sql` | re-creates eight read policies with the same meaning in a faster form, adds `current_admin_household_id()` and the index `simulation_readings (device_id, sampled_at)` |
| `20261201000009_phase3_1_demonstration_flag.sql` (Phase 3.1) | adds `households.is_demonstration boolean not null default false` (existing households stay `false`; not settable through the app) |

**State of `jk_dev` checked before writing this (read-only, counts only, 2026-11-30):** 5
migrations applied (up to `20261129000005_simulation_heartbeat.sql`), 2 households,
4 memberships, 3 devices, 0 readings, 0 alerts. The Phase 2 migration (`…0006`) has **not**
been applied yet, so the next `db:migrate` applies 0006, 0007, 0008 and 0009 in order. Read
[`PHASE2_DEV_DATABASE_UPGRADE.md`](PHASE2_DEV_DATABASE_UPGRADE.md) for what 0006 changes. In
short: no data is removed, and existing sign-in cookies stop working, so you sign in again.

## Steps (PowerShell)

1. Stop `npm run dev` if it is running (Ctrl+C in its terminal).
2. Apply pending migrations to `DATABASE_URL` (`jk_dev`):

   ```powershell
   npm run db:migrate
   ```

   Only migrations not yet recorded in `jk_meta.migrations` are applied, each in its own
   transaction. Running it again does nothing.
3. Start the app:

   ```powershell
   npm run dev
   ```

4. Sign in again (needed once because of the Phase 2 server-side sessions), then open
   **Manage household → Analytics** or **Reports**.

**Never** run `npm run db:reset` against `jk_dev`; it drops and recreates the schemas.

## Tested upgrade path

`tests/integration/migration-upgrade.test.ts` builds throwaway databases (`jk_upgrade`) and
checks Phase 1.1 → latest and Phase 2 → latest with data in place (households, members,
physical device, 50 readings, alert, acknowledgement, command): row counts are unchanged and
`anon` cannot execute the new function.

## Benchmark database

`scripts/bench-analytics.ts` creates and drops its own database, `jk_analytics_bench`, on the
local server. It never touches `jk_dev`:

```powershell
node --import ./scripts/no-server-only.mjs --import tsx scripts/bench-analytics.ts --plans
```
