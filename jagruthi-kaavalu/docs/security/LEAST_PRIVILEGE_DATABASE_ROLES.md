# Least-privilege PostgreSQL roles (Phase 4)

**Status:** implemented and tested on isolated databases (`jk_test`, `jk_e2e`, `jk_upgrade`,
`jk_bench_p4`). **Not yet adopted on `jk_dev`**: adoption changes which login the app uses and needs
the owner's explicit action ([`PHASE4_DEV_DATABASE_UPGRADE.md`](../setup/PHASE4_DEV_DATABASE_UPGRADE.md)).

Migrations: `20261202000010_phase4_least_privilege_roles.sql` (runtime and maintenance group roles,
grants, policies, function hygiene), `…0011_phase4_hourly_rollups.sql` (maintenance grants),
`…0012_phase4_platform_intelligence.sql` (platform functions). Provisioning: `scripts/db-roles.ts`.

## 1. Privilege inventory before Phase 4 (measured on `jk_dev`, read-only)

| Item | Finding |
|---|---|
| Application login | `postgres`: **superuser, BYPASSRLS, CREATEDB, CREATEROLE** |
| Table and function owner | `postgres` (all objects in `public`, `auth`, `local_auth`) |
| `asService()` | ran on the superuser connection: RLS bypassed, any table writable, any role assumable |
| `asUser()` | `SET LOCAL ROLE authenticated` + JWT claim: RLS applies (unchanged) |
| Rate limiter | queried the pool **outside** any transaction (superuser) |
| Roles | `anon`, `authenticated` (no attributes), `service_role` (BYPASSRLS, unused by the app) |
| SECURITY DEFINER functions | 40+, all owned by `postgres`; migration 0002's used `search_path = public` **without `pg_temp`** (a caller's temporary table could shadow an unqualified name; names were schema-qualified, so no exploit was found) |
| PUBLIC execute | revoked in 0002/0006 for functions existing then; re-asserted for all functions in 0010 |

`asService()` call sites (all reviewed): local authentication (sessions, credentials, email tokens,
outbox, `auth.users`), device authentication and telemetry ingestion, device events and command
acknowledgement, pairing codes, provisioning and secret rotation, notification fan-out and
subscriptions, simulation engine, lab sessions and research-export records, audit rows written by
the server, the dev mailbox page, `pg_database_size`, and (now) rate limiting.

## 2. Target architecture

```mermaid
flowchart LR
  subgraph Logins["LOGIN roles (NOINHERIT: hold nothing themselves)"]
    APP[jk_app<br/>web runtime]
    WRK[jk_worker<br/>maintenance CLI]
    MIG[postgres / owner<br/>migrations only]
  end
  subgraph Groups["NOLOGIN group roles"]
    AUTH[authenticated<br/>RLS policies by household]
    SVC[jk_service<br/>explicit grants + per-table policies]
    MNT[jk_maintenance<br/>rollups, backfill, retention]
  end
  APP -- "SET LOCAL ROLE (asUser)" --> AUTH
  APP -- "SET LOCAL ROLE (asService)" --> SVC
  WRK -- "SET LOCAL ROLE" --> MNT
  AUTH -- EXECUTE --> DEF[SECURITY DEFINER functions<br/>reviewed, search_path pinned]
  MIG -- owns --> DEF
```

| Identity | Role | Attributes | Purpose |
|---|---|---|---|
| A. Migration identity | `postgres` (local) / project owner (Supabase) | owner | `npm run db:migrate`, `npm run db:roles`. Never used by HTTP requests once `jk_app` is adopted. Set `MIGRATION_DATABASE_URL`. |
| B. Runtime | `jk_app` → `authenticated`, `jk_service` | LOGIN NOINHERIT, no SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE/REPLICATION | every web request |
| C. Maintenance | `jk_worker` → `jk_maintenance` | same restrictions | `npm run analytics:rollup` (rollups, backfill, retention, validation) |
| D. Platform analytics | `authenticated` + `is_system_admin()` | — | aggregate-only SECURITY DEFINER `platform_*` functions that assert authority in the database |
| E. Tenant provisioning (future) | `jk_provisioner` (not created) | CREATEDB only, separate credential, never in the web app | Phase 4.5 proposal |

Every transaction assumes its role with `SET LOCAL ROLE`, which ends with the transaction, so a
pooled connection never carries an identity or JWT claims into the next request (tested). Because
the login role is NOINHERIT and owns no grants, a query issued outside `asUser`/`asService` fails
closed ("permission denied").

### jk_service grants (migration 0010)

| Table | Privileges | Policy |
|---|---|---|
| `profiles`, `user_preferences`, `households`, `household_members` | SELECT | `for all to jk_service using (true)` |
| `devices`, `device_credentials`, `device_pairing_tokens`, `device_status` | SELECT, INSERT, UPDATE | same |
| `sensor_readings` | SELECT, INSERT (no DELETE) | same |
| `test_sessions` | SELECT, INSERT, UPDATE | same |
| `experiment_labels`, `calibration_history` | SELECT, INSERT | same |
| `research_exports` | INSERT | same |
| `alert_events`, `device_commands`, `notification_subscriptions` | SELECT, INSERT, UPDATE | same |
| `alert_acknowledgements`, `command_acknowledgements`, `notification_logs` | SELECT, INSERT | same |
| `simulation_sessions` | SELECT, INSERT, UPDATE, DELETE | same |
| `simulation_readings`, `simulation_events` | SELECT, INSERT, DELETE | same |
| `rate_limits` | SELECT, INSERT, UPDATE, DELETE | same |
| `audit_logs` | **INSERT only** | insert policy |
| `local_auth.*`, `auth.users` (local mode only) | as used; `auth.users` UPDATE only on `email_confirmed_at` | no RLS on these schemas |

Not granted (tested): `household_invitations`, `sensor_hourly`, `audit_logs` SELECT/UPDATE/DELETE,
`sensor_readings` DELETE, TRUNCATE, DDL, `purge_old_readings`, maintenance functions.

### jk_maintenance grants (migration 0011)

SELECT on `sensor_readings`; column-level SELECT on `households(id)`, `device_status(device_id,
sample_interval_ms)`, `test_sessions(id, keep_high_resolution)`; full access to `sensor_hourly`,
`sensor_hourly_dirty`; SELECT/UPDATE `rollup_state`; SELECT/INSERT/UPDATE `maintenance_runs`; INSERT
`audit_logs`; DELETE on `sensor_readings` **only for rows older than 7 days** (row policy). No access to
people, sessions, invitations, credentials or subscriptions (tested).

## 3. Remaining elevated paths (disclosed)

1. **SECURITY DEFINER functions** run as their owner (the superuser locally). They are the reviewed
   elevated surface: household business functions (Phases 0–3), `platform_*` (Phase 4, each starts with
   `assert_system_admin()`), `purge_old_readings`, the rollup marking trigger and integrity triggers.
   All pin `search_path = public, pg_temp`; none is executable by PUBLIC or `anon` (tested). Running them
   under a dedicated non-superuser owner is a Phase 5 hardening item.
2. **jk_service is row-wide on its tables.** It has no user identity, so per-row restriction is done by
   the authenticated server code (device bearer secret, session cookie, `CRON_SECRET`). Its *command*
   surface is restricted; its *row* surface is not.
3. **jk_app may assume both groups.** PostgreSQL checks `SET ROLE` against the session user, so a SQL
   injection inside an `asUser` transaction could switch to `jk_service`. All queries are parameterised
   (postgres.js tagged templates); `tx.unsafe` is used only with constant strings. `jk_app` cannot assume
   `postgres`, `service_role` or `jk_maintenance` (tested).
4. **Before adoption** (current `jk_dev` state), the pool login is still the superuser: `asService` and
   `asUser` *transactions* already run as restricted roles, but the login itself could do anything. The
   System health page and insight `db_privileged` report this.
5. Append-only audit records are protected from application roles, not from a database superuser.
6. **Test logins.** `jk_app_test`, `jk_worker_test` and `jk_app_e2e` are cluster-wide. Because any session
   can set the JWT-claims setting (that is how `asUser` works), an enabled test login could act as any user
   of any database on the server whose id it knows. The test harness therefore enables them only for the
   duration of a run (random password per run) and sets them `NOLOGIN PASSWORD NULL` afterwards (vitest
   global-setup teardown, Playwright `globalTeardown`); the password file is deleted. The same applies to
   production: whoever holds the `jk_app` password can act as any user, so it is a server secret.

## 4. Local versus Supabase

| | Local PostgreSQL | Supabase |
|---|---|---|
| Group roles | created by migration 0010 (`postgres` has CREATEROLE) | Supabase's `postgres` role has CREATEROLE: same migration works (not verified live) |
| `local_auth`, `auth.users` grants | applied | skipped automatically (`to_regnamespace('local_auth') is null`) |
| Login | `jk_app` via `npm run db:roles` | create `jk_app` the same way; connect through the **session** pooler (transaction pooler: `SET LOCAL` still works; prepared statements are disabled in `db.ts`) |
| `service_role` | unused by the app | unchanged; never give its key to the app |

## 5. Provisioning (one-time, per database)

```powershell
# 1. as the owner: apply migrations (creates jk_service, jk_maintenance)
$env:MIGRATION_DATABASE_URL = "postgres://<owner>:<password>@localhost:5432/<db>"
npm run db:migrate
# 2. as the owner: create the login roles (passwords from env, or generated into .env.db-roles.local)
npm run db:roles -- --apply --generate
npm run db:roles -- --check          # prints attributes only, never passwords
```

Passwords are sent as SCRAM-SHA-256 verifiers, so they do not appear in SQL text or server logs.

## 6. Rollback

Point `DATABASE_URL` back at the previous login (the owner) and restart the app; nothing else changes.
The group roles and grants can stay (they are inert without a login). To remove the logins:
`DROP ROLE jk_app; DROP ROLE jk_worker;` (after `REVOKE CONNECT ON DATABASE <db> FROM …`).

## 7. Verification

`tests/integration/phase4-roles.test.ts` (9 tests), plus: the existing service, analytics and
platform suites run with the server modules connected as `jk_app_test`; the Playwright suites run the
production server as `jk_app_e2e`; the upgrade test ingests as `jk_service` on an upgraded 0005 schema.
