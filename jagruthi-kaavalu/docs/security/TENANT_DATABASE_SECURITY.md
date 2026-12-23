# Phase 4.5 security: household database isolation, credentials, privileges, test isolation

This file consolidates the Phase 4.5 security documents:
- tenant database isolation;
- credential management;
- function privileges;
- cross-database authorisation;
- test database isolation.

The architecture is described in [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md).

**What "physical" means here:** each household has its own PostgreSQL database, with its own catalog, roles, CONNECT rights and files, on **one PostgreSQL server**. It is not a separate server, disk or machine. A compromise of the server or of a superuser account still exposes every household.

## 1. Isolation layers (each tested)

| Layer | Mechanism | Test |
|---|---|---|
| Database | CONNECT revoked from PUBLIC. Only the household's runtime login, its maintenance login and the provisioner may connect. | `isolation.test.ts`: "tenant A cannot connect to tenant B's or C's database…", "tenant credentials cannot connect to the control plane or the shared test database", "a password for one household does not work for another household's login" |
| Login | One runtime and one maintenance login per household database. NOINHERIT, no CREATEDB, CREATEROLE or BYPASSRLS. | `isolation.test.ts` role-attribute assertions |
| Identity | `jk_tenant.identity` (immutable row) is compared with the expected household on every transaction. A mismatch gives `TENANT_IDENTITY_MISMATCH`. Identity CHECK constraints on every household table reject another household's rows. | `isolation.test.ts`: "a household database rejects rows for another household even from its own service role"; `maintenance.test.ts`: a snapshot claiming another household is refused |
| Routing | The household id comes only from the control plane's membership of the session user, never from the request. | `database-mode.test.ts`: "a user who is not a member of household A cannot route to its database (403, no fallback)", "membership removal takes effect on the very next request" |
| Row level | RLS remains enabled inside household databases (claims `{sub, hid, hrole}`, transaction-local) | `isolation.test.ts` |
| No fallback | A household database that is not ready gives 503. A mode mismatch gives 503. Neither falls back to shared tables. | `credentials.test.ts`, `database-mode.test.ts` |

## 2. Credentials

- **Generation and transport:**
  - Passwords are 32 random bytes.
  - The SCRAM-SHA-256 verifier is computed by the provisioner, so plaintext never reaches PostgreSQL's statement log.
- **Storage:**
  - `public.tenant_credentials` stores only AES-256-GCM ciphertext: a 12-byte random IV, a 16-byte tag and the key id.
  - The AAD is `household | purpose | version`, so a ciphertext cannot be moved to another household or purpose. This is tested.
  - Who can read the table:
    - the provisioner reads all rows;
    - the web runtime (`jk_service`) can SELECT only the encryption columns, and only rows with `purpose = 'runtime'` (RLS policy);
    - the worker (`jk_maintenance`) reads the same columns.
  - The router decides which household's row it decrypts, from the session user's membership. A compromised web process holding the key could decrypt any household's **runtime** credential, but never the maintenance one. This is a known limitation of one shared web process; a per-request credential broker is a Phase 5 candidate.
- **Keys:** `TENANT_SECRET_KEYS` (`id:base64`, comma-separated) and `TENANT_SECRET_ACTIVE_KEY` are environment variables, outside the database and outside the repository.
- **Rotation** (`tenancy rotate <id>`):
  - sets new passwords and increments the version;
  - retires the old rows;
  - old passwords fail with SQLSTATE `28P01`;
  - pools keyed by `(database, version)` drain the old version. This is tested.
- **Re-wrap** (`tenancy rewrap`): re-encrypts with the active key and is idempotent. A credential that cannot be decrypted is reported by household id, left unchanged, and should then be rotated. This is tested.
- **Never exposed:**
  - No API, page, log line or audit record contains a password, ciphertext, login name, database name or connection string.
  - `platform.test.ts` checks `/api/system/tenancy`'s data for all of these.
  - Audit records contain only the credential version.

## 3. Function and role privileges (P4.5-18 / 19)

- **Before Phase 4.5:** every control-plane object, including 65 SECURITY DEFINER functions in the test database and 27 in `jk_dev`, was owned by the superuser `postgres`. A flaw in any definer function therefore executed with superuser rights.
- **After `tenancy adopt-ownership`:**
  - every object in `public`, `auth`, `jk_meta` and `local_auth` is owned by **`jk_owner`**: NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOREPLICATION;
  - extension members (`citext`) stay with the extension, and `jk_owner` is granted EXECUTE on them;
  - tables and functions move together, so the aggregate results are unchanged. The whole `npm test` suite, including Phase 4's exact-count tests, runs against adopted databases.
- **Re-adoption after migrations:** the migration runner re-applies adoption after migrating an adopted database. An invariant test asserts that no object is superuser-owned and that no table uses FORCE RLS.
- **Household databases:**
  - owned by `<db>_o` (NOLOGIN);
  - backup and restore run as that role (`pg_dump`/`pg_restore --role`);
  - a restore is checked to contain no superuser-owned object.
- **`jk_service` in database mode** (`tenancy service-privileges database`, also applied by the legacy cutover) has no privileges on the control plane's `sensor_readings`, `alert_events`, `alert_acknowledgements`, `device_commands`, `command_acknowledgements` and `notification_logs`. A code path that still touched them would fail loudly instead of writing household data into the shared database.
- **The provisioner** (`jk_provisioner`) has CREATEDB and CREATEROLE but is **not** a superuser. The web application cannot use it, and its credentials are only in `PROVISIONER_DATABASE_URL` for the worker and CLI.

**Residual risk:** CREATEROLE in PostgreSQL 16 lets the provisioner administer the roles it creates, and grant membership in roles on which it holds ADMIN OPTION. It cannot create superusers, and cannot grant BYPASSRLS or REPLICATION unless it has those attributes itself. It is still the most powerful non-superuser identity, so keep its password only on the server.

## 4. Cross-database authorisation

There is no cross-database SQL; the server combines results. The control plane decides who may act on which household:
- membership and role;
- system-administrator status;
- research consent;
- device registry and generation.

The household database enforces the decision again with RLS, using the claims set by the router.

Operations that need both databases, such as a valve shut-off request, follow this order:
1. authorise in the control plane;
2. ensure the device is attached with the current generation;
3. execute in the household database with that generation.

A stale generation is refused (`DEVICE_REASSIGNED`).

The platform (system administrators) cannot control valves; remote reopening does not exist. Neither changed in Phase 4.5.

## 5. Test database isolation (task M)

Destructive cleanup (`src/lib/server/tenancy/cleanup.ts`, shared by the tests and `tenancy cleanup-test`) drops a database only if **all** of the following hold:
1. its name matches exactly `jk_tt_<16 hex>`, or `jk_tr_<16 hex>_<6 hex>` (scratch restore);
2. it is not `jk_dev`, `postgres`, a template, a name in `TENANCY_PROTECTED_DATABASES`, or the database named in `.env.local`'s `DATABASE_URL`;
3. its `jk_tenant.identity` says `is_test = true` and names the matching test tenant;
4. it is registered as a test tenant in the given test control plane.

A name prefix alone is never sufficient. Production-pattern databases (`jk_t_`) are never candidates.

The test logins (`jk_provisioner_t45`, `jk_app_t45`, `jk_worker_t45`, `jk_app_test`, `jk_worker_test`) are disabled in teardown.

The project's test databases (`jk_test`, `jk45_control_test`, `jk_upgrade`, `jk_e2e`) accept CONNECT only from their test logins (PUBLIC revoked). `jk_dev` was **not** changed; see [PHASE4_5_DEV_DATABASE_UPGRADE.md](../setup/PHASE4_5_DEV_DATABASE_UPGRADE.md) Stage 3.
