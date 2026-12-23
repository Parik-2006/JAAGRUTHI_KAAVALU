# Household isolation and tenancy

## 1. What is implemented: one shared database with enforced logical isolation

All households live in **one PostgreSQL database** (`jk_dev` locally, one Supabase project in the cloud). Every household-owned row carries a `household_id`. Isolation is enforced in three independent layers:

| Layer | Mechanism | Where |
|---|---|---|
| Application | The household id comes from the server-side membership of the verified session, never from the request. Route guards are central and checked by a test. | `src/lib/server/auth.ts`, `tests/unit/route-guards.test.ts` |
| Database reads | Row Level Security on every table. User queries run as role `authenticated`, which owns no tables and has no BYPASSRLS. | `supabase/migrations/…0002_functions_and_rls.sql`, `src/lib/server/db.ts` `asUser()` |
| Database writes | No direct `INSERT`/`UPDATE`/`DELETE` grants on household tables. All changes go through SECURITY DEFINER functions that check `is_household_admin()` / `is_household_member()` for `auth.uid()`, with `search_path` pinned. | migrations 0002, 0006 |
| Cross-table consistency | Commands and alerts must belong to their device's household (`HOUSEHOLD_MISMATCH`). One household per account (`unique(user_id)`). | migration 0006 |

**Server-side bypass.** The connection role in local development is the PostgreSQL superuser (`postgres`). `asService()` uses it deliberately, bypassing RLS, for device ingestion, authentication bookkeeping, notification fan-out and the system administrator's lab tools. Each such call path authenticates the caller first:

- device bearer: `authenticateDevice()`;
- session: `getSessionInfo()`;
- simulation access: `assertSimAccess()`.

It is a trusted path, not a tenant path. Recommended for production (Phase 8): connect as a dedicated non-superuser login role that is a member of `authenticated`, and switch to `service_role` only inside `asService()`.

### Coverage by data type

| Data | Table(s) | Read isolation | Write path |
|---|---|---|---|
| Household details | `households` | members of that household | `create_household`, `rename_household`, `set_research_consent`, `leave_household` (archive) |
| Memberships, seats | `household_members` | members | `accept_invitation`, `remove_member`, `leave_household`, `set_admin_seat`, `respond_admin_transfer` |
| Invitations | `household_invitations` | administrators of that household | `create_/regenerate_/revoke_/accept_invitation` |
| Administrator transfers | `household_admin_transfers` (new) | proposer, recipient, administrator | `initiate_/cancel_/respond_admin_transfer` |
| Devices, status | `devices`, `device_status` | members; system admins (device-level only) | `pair_device`, `create_virtual_device`, `rename_device`, `unpair_device`; device API (bearer) |
| Telemetry | `sensor_readings` | members; system admins | device API only |
| Alerts, acknowledgements | `alert_events`, `alert_acknowledgements` | members; system admins | device API, `acknowledge_alert` |
| Valve commands | `device_commands`, `command_acknowledgements` | members; system admins | `request_shutoff`, device API |
| Practice sessions | `simulation_sessions/_readings/_events` | members (household runs); system admins (lab runs) | server, after `assertSimAccess()` |
| Notification subscriptions | `notification_subscriptions` | none (server only) | `/api/me/push`; revoked on removal or leave |
| Preferences, tutorials | `user_preferences`, `tutorial_progress` | the user | the user |
| Research consent | `households.research_consent` | members | `set_research_consent` (administrator) |
| Audit records | `audit_logs` | administrators of that household; system admins | definer functions and the server only; append-only |
| Sessions, credentials, tokens, mailbox | `local_auth.*` | none (schema revoked from `anon`/`authenticated`) | server only |

## 2. Physical database per household: the original requirement

The original requirement asked for **every household to have its own isolated database**. Phase 2 does **not** implement physical per-household databases, and this requirement **remains outstanding**. Shared-database logical isolation is not the same thing, and this document does not treat it as equivalent.

### Comparison

| Criterion | A. Separate physical database per household | B. Separate schema per household | C. Shared database + RLS (implemented) |
|---|---|---|---|
| Isolation strength | Strongest: a query cannot reach another household even with a bug | Strong, but one role or `search_path` mistake crosses schemas | Strong if every layer is right. A single wrong grant or `asService` misuse could expose data; mitigated by three layers and tests. |
| Blast radius of a breach | One household | Possibly all, via the shared server | All households in the database |
| Cost (free tier) | Supabase free tier allows 2 projects, so A is impossible beyond 2 households on free hosting. Self-hosted PostgreSQL: databases are free, but each needs its own pool. | One project; schemas are free | One project |
| Scalability | Poor at thousands of households (connections, migrations) | Moderate: catalog bloat at large numbers of schemas | Good: indexes on `household_id` |
| Connection management | One pool per household database; a router to pick the database per request | One pool; `search_path` per request (risky with transaction poolers) | One pool |
| Migrations | Run N times; partial failures to reconcile | Run per schema | Run once |
| Backup and recovery | Per household (good for deletion and export) | Per schema (`pg_dump -n`) | Whole database, or row-level export |
| Supabase compatibility | Needs one project per household (Auth not shared) or a self-hosted cluster | Partial: PostgREST/RLS assume `public`; Supabase Auth is shared | Native |
| Local development | Needs `CREATE DATABASE` rights and a provisioning step per household | Simple | Simplest |
| Maintainability | Highest operational effort | Medium | Lowest |

**Recommendation for this project:** keep C for the Supabase-compatible prototype, hardened as in Phase 2. If physical separation is a hard requirement (for example for a deployment with a small number of high-assurance homes), use the design below on a **self-hosted PostgreSQL cluster**, not on Supabase's free tier.

### Migration design to per-household databases (not executed)

1. **Control-plane database** (`jk_control`): `auth.users`, `local_auth.*`, `profiles`, `households`, `household_members`, invitations, transfers, a `tenant_databases(household_id, dsn_secret_ref, schema_version, state)` table, and the device registry (`devices`, `device_credentials`, pairing). Membership checks stay here.
2. **Tenant databases** (`jk_h_<shortid>`): the household data plane: device status, readings, alerts, commands, acknowledgements, simulations, notification logs and household audit. These use the same migration files, minus the control-plane objects. RLS stays as defence in depth.
3. **Provisioning:** `create_household()` writes the household row with state `provisioning`. A provisioning worker runs `CREATE DATABASE` as a dedicated provisioner role, applies the tenant migrations and marks it `active`. It is idempotent and retryable, and the UI shows "setting up".
4. **Routing:** `db.ts` gets `tenantDb(householdId)` with a small LRU of pools (`max` 1–2 each). Device ingestion resolves the device to a household in the control plane, then writes to the tenant database.
5. **Data migration** from the shared database, one household at a time:
   1. Mark it read-only.
   2. Copy rows `WHERE household_id = X` into the new tenant database.
   3. Verify counts and checksums.
   4. Flip the routing entry.
   5. Keep the shared rows until a retention window passes.

   It is reversible until the shared rows are deleted.
6. **Operations:**
   - Run migrations across all tenant databases with a version table per database.
   - Back up each database separately.
   - Monitor the per-database connection budget (PostgreSQL `max_connections`).
7. **Cost:** free on a self-hosted cluster. Not possible within Supabase's free tier beyond 2 projects. Check current provider limits at deployment time.

Estimated effort: large (several weeks). It touches every query module, the device API, the tests and deployment. It was deliberately not started in Phase 2.

## 3. Relationships (implemented tables)

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : "id"
  AUTH_USERS ||--o| LOCAL_CREDENTIALS : "user_id (local mode)"
  AUTH_USERS ||--o{ LOCAL_SESSIONS : "user_id (local mode)"
  PROFILES ||--o| HOUSEHOLD_MEMBERS : "user_id (unique: one household)"
  HOUSEHOLDS ||--|{ HOUSEHOLD_MEMBERS : "household_id (1 admin, <=3 seats)"
  HOUSEHOLDS ||--o{ HOUSEHOLD_INVITATIONS : "household_id"
  HOUSEHOLDS ||--o{ HOUSEHOLD_ADMIN_TRANSFERS : "household_id (<=1 pending)"
  HOUSEHOLDS ||--o{ DEVICES : "household_id (<=1 active per kind)"
  DEVICES ||--o{ DEVICE_CREDENTIALS : "device_id (<=1 live)"
  DEVICES ||--o{ DEVICE_PAIRING_TOKENS : "device_id"
  DEVICES ||--o| DEVICE_STATUS : "device_id"
  DEVICES ||--o{ SENSOR_READINGS : "device_id"
  DEVICES ||--o{ ALERT_EVENTS : "device_id (same household)"
  DEVICES ||--o{ DEVICE_COMMANDS : "device_id (same household)"
  ALERT_EVENTS ||--o{ ALERT_ACKNOWLEDGEMENTS : "alert_id"
  DEVICE_COMMANDS ||--o{ COMMAND_ACKNOWLEDGEMENTS : "command_id"
  HOUSEHOLDS ||--o{ AUDIT_LOGS : "household_id (append-only)"
  PROFILES ||--o{ NOTIFICATION_SUBSCRIPTIONS : "user_id"
```

## 4. Concurrency control

All membership, seat, invitation, transfer and pairing changes run inside one SECURITY DEFINER function per action, in one transaction, after `SELECT … FOR UPDATE` on the household row (pairing locks the pairing-token row).

- Check-then-insert races are impossible because the check and the write happen under the same lock.
- The seat trigger re-checks on every insert and update path, including direct inserts by the server.
- Unique partial indexes back up the invariants: one administrator per household, one pending transfer per household, one pending invitation per email per household, and one live credential per device.

Forced-overlap tests (one transaction held open while the second is shown to block) are in `tests/integration/phase2-household.test.ts`:

- final-seat acceptance;
- concurrent transfer proposals;
- transfer acceptance racing a cancellation;
- one pairing code used by two households.
