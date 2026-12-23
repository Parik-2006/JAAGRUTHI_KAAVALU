# Final database architecture (Phase 5.1)

Consolidated reference for the final schema, isolation model, roles and data lifecycle. Detailed design documents remain in this folder (`DATABASE_SCHEMA.md`, `TENANT_DATABASES.md`, `HOURLY_AGGREGATION_SCHEMA.md`, `HOUSEHOLD_ISOLATION_AND_TENANCY.md`, `DATA_RETENTION.md`, `ANALYTICS_*`). Diagrams are in `docs/architecture/MASTER_SYSTEM_ARCHITECTURE.md` §5–§9, §17–§22.

## 1. Two isolation modes

| | Shared mode (default) | Database mode (`TENANCY_MODE=database`) |
|---|---|---|
| Household data | one database, row-level security on `household_id` | one PostgreSQL database per household |
| Identity, membership, devices registry | same database | control plane |
| Platform figures | SQL functions over the shared tables | synchronised projections `platform_tenant_*` |
| Web runtime login | `jk_app` (or the owner on an unadopted `jk_dev`) | `jk_app` on the control plane; per-household runtime logins via the router |
| Verified on | `jk_test`, `jk_e2e` (and the Phase 1 subset on `jk_dev`) | `jk45_control_test` + throwaway `jk_tt_…` databases |
| Status on `jk_dev` | Phase 1 schema (migrations 1–5 of 16) | not adopted |

Switching mode is a one-way, owner-approved procedure (legacy migration + cutover, with rollback); see `docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md`.

## 2. Control-plane / shared schema migrations

`supabase/migrations/` (applied by `npm run db:migrate`, recorded in `jk_meta.migrations`, forward-only; `supabase/local/0000_local_auth_shim.sql` provides `auth.users` and `local_auth.*` on plain PostgreSQL):

| # | File | Phase | Adds |
|---|---|---|---|
| 1 | `20261129000001_core_schema.sql` | 1 | profiles, households, members, devices, readings, alerts, commands, notifications, simulation, ML tables |
| 2 | `…000002_functions_and_rls.sql` | 1 | RLS policies, household functions |
| 3 | `…000003_research_consent.sql` | 1 | `set_research_consent` |
| 4 | `…000004_current_user_helpers.sql` | 1 | helpers |
| 5 | `…000005_simulation_heartbeat.sql` | 1 | simulation heartbeat (**`jk_dev` stops here**) |
| 6 | `20261129000006_phase2_household_security.sql` | 2 | seats, invitation lifecycle, admin transfer, archiving, audit immutability, rate limits |
| 7 | `20261130000007_phase3_household_analytics.sql` | 3 | analytics functions and indexes |
| 8 | `…000008_phase3_rls_performance.sql` | 3 | RLS rewrite (one household per account) |
| 9 | `20261201000009_phase3_1_demonstration_flag.sql` | 3.1 | `is_demonstration` |
| 10 | `20261202000010_phase4_least_privilege_roles.sql` | 4 | `jk_service`, `jk_maintenance`, grants |
| 11 | `…000011_phase4_hourly_rollups.sql` | 4 | `sensor_hourly`, `sensor_hourly_dirty`, `rollup_state`, `maintenance_runs` |
| 12 | `…000012_phase4_platform_intelligence.sql` | 4 | platform functions |
| 13 | `…000013_phase4_restrict_admin_raw_telemetry.sql` | 4 | raw telemetry only with consent |
| 14 | `20261203000014_phase4_5_control_plane.sql` | 4.5 | `tenancy_settings`, `tenant_databases`, `tenant_credentials`, `tenant_jobs`, `tenant_maintenance` |
| 15 | `…000015_phase4_5_platform_projections.sql` | 4.5 | `platform_tenant_*` projections, mode-aware platform functions |
| 16 | `20261207000016_phase5_household_safety.sql` | 5 | `incident_responses`, notification retry columns, preferences, readiness functions |

Phase 5.1 added **no migration**.

## 3. Household database schema

`supabase/tenant/` (applied per household by the provisioner / `npm run tenancy -- migrate`; version recorded in `jk_tenant.schema_migrations`; the router refuses any version other than `TENANT_SCHEMA_VERSION` = 3 (0003_live_hardware_dashboard: firmware diagnostics columns on sensor_readings), enforced by `tests/unit/tenancy-config.test.ts`):

| Version | File | Adds |
|---|---|---|
| 1 | `0001_tenant_baseline.sql` | `jk_tenant.identity`, households (one row), devices, device_status, sensor_readings, sensor_hourly (+dirty, rollup_state), alert_events, acknowledgements, device_commands, command_acknowledgements, notification_logs, simulation tables, audit_logs, maintenance_runs, telemetry_quarantine; RLS; identity CHECKs |
| 2 | `0002_phase5_incident_responses.sql` | `incident_responses`, `record_incident_response` |

Every household-data row carries `household_id`, and a CHECK ties it to `jk_tenant.identity`: a household database rejects rows for another household even from its own service role (tested).

## 4. Roles and privileges

| Role | Kind | Purpose |
|---|---|---|
| `postgres` | superuser | migrations and one-time setup only |
| `jk_owner` | NOLOGIN | owns control-plane objects after `adopt-ownership`; SECURITY DEFINER functions run as it |
| `jk_app` → `authenticated`, `jk_service` | login | web application |
| `jk_worker` → `jk_maintenance` | login | rollups, retention |
| `jk_provisioner` → `jk_provisioning` | login, CREATEDB, CREATEROLE, **not** superuser | household databases and roles |
| `jk_t_<h>_o` | NOLOGIN | owner of one household database |
| `jk_t_<h>` → `jk_tenant_user` / `jk_tenant_service` | login | router: member requests (RLS) / service work, one database only |
| `jk_t_<h>_m` → `jk_tenant_maint` | login | worker in one household database |

Test-only logins (`jk_app_test`, `jk_worker_test`, `jk_app_e2e`, `jk_app_t45`, `jk_worker_t45`, `jk_provisioner_t45`) are enabled only during test runs and disabled (`NOLOGIN PASSWORD NULL`) by teardown; verified after the final Phase 5.1 runs (master report §46).

## 5. Data lifecycle

| Data | Lifetime |
|---|---|
| Raw readings | 30 days by default (`--retention`, 7-day floor), only hours already summarised are purged |
| Hourly summaries | 400 days by default |
| Alerts, commands, responses, audit | kept (audit rows are immutable) |
| Notification subscriptions | revoked on 404/410 from the push service |
| Archived households | data and database kept; never dropped by archiving |

## 6. Known database limitations

- One PostgreSQL server holds every database: a server or disk loss affects all households (backups are per household and per control plane).
- `max_connections` 100 limits database mode to roughly 64 household connections across the web server and worker; PgBouncer is not configured.
- The web process can decrypt every household's runtime credential (it holds the key ring).
- Fleet coverage ignores the partial first hour after pairing.
- `jk_dev` is on the Phase 1 schema until the owner runs the adoption runbook.
