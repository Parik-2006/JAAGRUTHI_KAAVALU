# Phase 4.5 databases: control-plane schema, household-database schema, migrations, legacy migration

This file consolidates the control-plane schema, the household-database schema, the table-ownership matrix and the multi-tenant migration design.

For the architecture and diagrams, see [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md). The table-ownership matrix is in §2 there.

## 1. Control plane (migrations 0014, 0015)

The existing schema remains in place: identities, households, memberships, invitations, the device registry, audit and the Phase 4 tables. Phase 4.5 adds:

| Table | Purpose | Who writes |
|---|---|---|
| `tenancy_settings` | single row: `mode` (`shared` / `database`), `name_prefix` (`jk_t`, or `jk_tt` for tests), expected household schema version | administrator (setup, legacy cutover) |
| `tenant_databases` | registry, one row per household: database name, owner, runtime and maintenance logins, `status` (state machine), `schema_version`, errors, `is_test` | registration trigger, provisioner; the worker updates status and schema |
| `tenant_jobs` | durable jobs (`provision`, `device_attach`, `device_release`, …): idempotency key, attempts, lease, `run_after` back-off | triggers (outbox), provisioner, worker |
| `tenant_credentials` | AES-256-GCM-encrypted passwords per household, purpose and version; history kept and retired | provisioner |
| `tenant_maintenance` | per household: last rollup and sync, consecutive failures, `next_attempt_at` | worker |
| `platform_tenant_snapshots` / `_hours` / `_incidents` / `_ack_delays` / `_notifications` | versioned, replace-by-key **projections** (aggregates only) | worker |
| `devices.assignment_generation` | incremented on every change of household; trigger-maintained | trigger |

Functions added by 0015:
- `tenancy_is_database()`;
- `platform_tenant_freshness()`, `platform_tenancy_overview()`, `platform_tenant_rollup_status()`;
- `platform_research_consenting()`, `platform_research_still_consenting()`, `platform_record_research_export()`.

The Phase 4 platform functions were re-created with **mode-exclusive** sources: shared tables `where not tenancy_is_database()`, projections `where tenancy_is_database()`.

## 2. Household database (`supabase/tenant/0001_tenant_baseline.sql`)

- **Shared-mode tables:** the same names and columns as in shared mode, so the same queries and analytics code run unchanged. These are:
  - `households` (id only);
  - `devices` (history, with `assignment_generation` and `released_at`);
  - `device_status`, `sensor_readings` (with `assignment_generation`);
  - `alert_events`, `alert_acknowledgements`, `device_commands`, `command_acknowledgements`;
  - `notification_logs`;
  - `simulation_*`;
  - `audit_logs`;
  - `sensor_hourly`, `sensor_hourly_dirty`, `rollup_state`, `maintenance_runs`.
- **Foreign keys** to profiles and auth are dropped, because users live in the control plane.
- **New objects:**
  - `telemetry_quarantine`, with reasons `before_assignment`, `generation_mismatch` and `after_release`;
  - the `jk_tenant` schema:
    - `identity` (immutable);
    - `schema_migrations`;
    - `attach_device`, `release_device`;
    - `platform_snapshot`;
    - `research_hours`;
    - `bind_identity`.
- **`public.request_shutoff`:** the household-side shut-off request; it takes the device's assignment generation.
- **Group roles** (cluster-wide, NOLOGIN): `jk_tenant_user`, `jk_tenant_service`, `jk_tenant_maint`. The per-household logins are NOINHERIT members of these and `SET LOCAL ROLE` per transaction.
- **Identity CHECK constraints:** added by `bind_identity`, on every household table: `household_id is null or household_id = <this household>`.

## 3. Household schema migrations (P4.5-17)

`src/lib/server/tenancy/tenant-migrations.ts`:
- **Files:** `supabase/tenant/NNNN_name.sql`, numbered without gaps.
- **Per file and per household:**
  - one transaction;
  - an advisory lock;
  - `SET LOCAL ROLE <db>_o`, so new objects are owned by the household owner and never by a superuser;
  - the file is recorded with its SHA-256 checksum.
- **Checksum check:** an applied file whose content changed is refused (`TENANT_MIGRATION_CHECKSUM_MISMATCH`).
- **Upgrades:** `npm run tenancy -- migrate --all` upgrades each household separately. A failing household is left on its version as `upgrade_required`, and the others continue.
- **Version gate:** the router refuses a household whose version is not the expected one (`TENANT_UPGRADE_REQUIRED`). It never runs new code against an old schema.
- **Tests** (`tenant-migrations.test.ts`), using a fake version 2:
  - the migration is applied to households A and B, not C;
  - it is idempotent;
  - new objects are owner-owned;
  - a failing version 3 rolls back completely;
  - an edited historical migration is refused.

> **Note:** `0001_tenant_baseline.sql` changed during Phase 4.5 development. Only throwaway test household databases exist, and none was deployed. From the final Phase 4.5 commit onwards it is **frozen**: any change must be a new `0002_…` file.

## 4. Legacy migration design (`src/lib/server/tenancy/legacy.ts`)

| Step | What | Idempotent / safe |
|---|---|---|
| discover | households and per-table row counts; devices without a household | read only |
| plan | target database names, registry state, preconditions, blockers | read only |
| provision | registers each household exactly as the registration trigger does, then provisions | yes (existing ones are resumed) |
| copy | one **household-database transaction** per household. Rows travel as JSON text, so timestamps keep their microseconds (a `Date` round trip would truncate them). Earlier devices are copied as released history. | refuses to copy into a household database that already holds data |
| validate | per table: row count plus an md5 fingerprint of the ordered row texts. Both sides use `timezone = UTC`; columns are the intersection; `computed_at` is excluded. | read only |
| cutover | requires `--confirm <database>`; **global only**; re-validates every household and refuses on any difference; sets mode `database`; revokes `jk_service` on the shared household tables | single transaction |
| rollback | requires confirmation; mode `shared`; restores the grants. Writes made in household databases after cutover are not copied back, and the household databases are kept. | — |

Tested end to end on `jk45_legacy_test` (`backup-legacy.test.ts`):
- the full sequence, including a shared write after the copy being detected;
- per-household cutover being refused;
- device history across two households;
- the lab device staying in the control plane;
- rollback.

**Not run on `jk_dev`.**
