# Jaagruthi Kaavalu: Phase 4.5 implementation report

**Database-per-household tenancy on one PostgreSQL server, with a control plane, secure routing, recovery tooling and privilege hardening**

- **Branch:** `feature/phase-4-5-physical-household-tenancy`, from `6cf7165` ("Phase 4 final review fixes").
- **Nature of the project:** an academic prototype, not certified gas-safety equipment.
- **Not done:** nothing was pushed, merged or deployed, and Phase 5 was not started.
- **`jk_dev`:** read only in this phase. No household was migrated, no ownership or CONNECT change was made, and no credential was rotated.

## Reading guide: four states that must not be confused

| State | Meaning | Phase 4.5 status |
|---|---|---|
| 1. Implemented | the code, migrations and tools exist on the branch | **yes** |
| 2. Verified in isolation | exercised by automated tests on throwaway databases (`jk_test`, `jk45_control_test`, `jk45_legacy_test`, `jk_e2e`, and `jk_tt_…` / `jk_tr_…` test household databases) | **yes**, for the items marked verified in §90 |
| 3. `jk_dev` households migrated | the two real development households copied into their own databases | **no.** The migration needs the owner's approval ([PHASE4_5_DEV_DATABASE_UPGRADE.md](../setup/PHASE4_5_DEV_DATABASE_UPGRADE.md)) |
| 4. Adopted on `jk_dev` | `jk_dev` running in database mode with `jk_owner` ownership and restricted CONNECT | **no** |

"Physical" in this report means **one PostgreSQL database per household on the same PostgreSQL server**. Each has its own catalog, roles, CONNECT rights and data files. These are **not** separate servers, disks or machines, and anyone with superuser access to that server, or with the server's files, can still read every household.

Supporting documents (consolidated, so that the same material is not repeated in many files):
- [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md): architecture, ownership matrix, state machine, routing, telemetry, consistency, credentials, pools, least privilege.
- [TENANT_DATABASES.md](../database/TENANT_DATABASES.md): control-plane and household schemas, household-schema migrations, legacy migration design.
- [TENANT_DATABASE_SECURITY.md](../security/TENANT_DATABASE_SECURITY.md): isolation layers, credentials, function privileges, cross-database authorisation, test isolation.
- [TENANT_PERFORMANCE_BENCHMARKS.md](../database/TENANT_PERFORMANCE_BENCHMARKS.md): Scenarios A–E.
- [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md): setup, operation, backup and restore, maintenance, Task Scheduler.
- [PHASE4_5_DEV_DATABASE_UPGRADE.md](../setup/PHASE4_5_DEV_DATABASE_UPGRADE.md): the separately approved adoption on `jk_dev`.

---

## 1. Executive summary

- **Two modes.**
  - `TENANCY_MODE=shared` (the default) is Phase 4, unchanged.
  - `TENANCY_MODE=database` keeps identities, memberships, the device registry, jobs, encrypted credentials and aggregate projections in a **control plane**. Each household's private operational data lives in **its own PostgreSQL database**, `jk_t_<16 hex>`.
  - Each household database has a NOLOGIN owner and two login roles of its own (runtime and maintenance), and CONNECT is revoked from PUBLIC.
- **Proven isolation.**
  - In the tests, at least three real household databases are provisioned per run.
  - A household's login cannot connect to another household's database, to the control plane or to the shared test database.
  - Identity rows and CHECK constraints reject another household's rows, even when they come from the database's own service role.
  - RLS stays on inside every household database.
- **Fail-closed routing.**
  - The household comes only from the session user's control-plane membership, re-checked on every transaction.
  - A household that is not ready, or not upgraded, answers 503 (`TENANT_NOT_READY`, `TENANT_UPGRADE_REQUIRED`). So does a mode mismatch (`TENANCY_MODE_MISMATCH`).
  - None of these ever falls back to shared tables.
- **Durable provisioning.** A household is registered and its provisioning job queued **in the same transaction** as `create_household()`. A non-superuser provisioner (CREATEDB/CREATEROLE only) then creates the database through a resumable state machine.
- **Credentials.**
  - Passwords are 32 random bytes; the SCRAM verifier is computed client-side.
  - Storage is AES-256-GCM with an AAD bound to household, purpose and version. Keys live in the environment, not in the database.
  - Rotation and master-key re-wrap are both tested.
- **Bounded pools.** Each process uses at most 16 pools × 2 connections and 20 household transactions in flight (the defaults). Pools close when idle and are evicted least-recently-used. An unreachable household backs off without affecting the others.
- **IoT.**
  - Telemetry, alerts and shut-off requests are written to the device's **current** household database, using assignment generations.
  - Readings that cannot be attributed are quarantined, never mixed in.
  - The device receives its acknowledgement only after the household commit.
  - There is no platform valve control and no remote reopening, and physical actuation logic was not changed.
- **Analytics.**
  - Hourly rollups run per household database.
  - The platform reads only versioned, replace-by-key **aggregate projections**, with fresh / stale / missing labels.
  - Research exports are consent-checked in the control plane before and after extraction, and pseudonymised per export.
- **Recovery.**
  - Per-household `pg_dump` runs as the household owner and produces a manifest with a SHA-256.
  - A restore is verified in a scratch database.
  - Replacement is guarded, and validated against the database's own identity and contents.
  - The legacy shared → database migration covers discover, plan, provision, copy, validate, global cutover and rollback, and has been tested on fixtures.
- **Privilege hardening.**
  - Every control-plane object, including all SECURITY DEFINER functions, can be moved from superuser ownership to the NOLOGIN, non-superuser `jk_owner`. This is opt-in and tested: the whole test suite runs against adopted databases.
  - In database mode, `jk_service` loses its access to the shared household-data tables.
  - The project's test databases accept CONNECT only from their test logins.
- **Measured, not assumed.** Scenarios A–E were run once, alone, on this laptop (§59–§65). Recorded results: provisioning one household database 5240 ms; warm household status 65.7 ms median; 30-day analytics on 1,036,800 readings 100.8 ms median with hourly summaries (the raw-only path did not complete); 25 of 25 households provisioned; 9 of 25 simultaneous status requests failed, most likely refused by pool saturation (§62). Scenario E (maintenance) was started by the script, but its result is **not in the recorded file**.
- **Final verification on the final code.** **Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The earliest recorded run of the Phase 4.5 final code is the Phase 5 baseline at `f3e7a37` (the Phase 4.5 code with only previously uncommitted Phase 4.5 files added; Phase 5 report §4): lint and typecheck clean, `npm test` 360/360, production build succeeded, production browser suite 71 passed and 4 skipped (screenshot specs gated by `SHOTS=1`). The final software verification is in the Phase 5.1 master report.
- **Not done.** See §79 and §90. In short:
  - `jk_dev` was not migrated or adopted;
  - there was no browser run in database mode, so the database-mode server paths were verified by integration tests;
  - there was no live ESP32, push, email or Supabase verification;
  - native-speaker review and a manual screen-reader pass were not performed.

## 2. Starting repository state

- **Commit:** `6cf7165`, on the Phase 4 branch, with a clean working tree. The new branch `feature/phase-4-5-physical-household-tenancy` was created from it.
- **Machine:**
  - PostgreSQL 16.16 on Windows, `max_connections` = 100;
  - binaries in `C:\Program Files\PostgreSQL\16\bin`, not on `PATH`;
  - Node 24.
- **`jk_dev`, inspected read only:**
  - migrations 0001–0005 applied;
  - 2 households, 4 memberships, 3 devices, 0 raw readings;
  - 27 SECURITY DEFINER functions, all owned by `postgres`;
  - no tenancy tables.

## 3. Phase 4 baseline verification

Before any change: lint and typecheck clean, `npm test` **305/305** (21 files).

The Phase 4 report recorded its own figures:
- 62 passed / 4 skipped production browser tests;
- the rollup benchmark (30-day 8,438 → 68 ms; 7-day 1,630 → 50 ms).

Phase 4.5 kept all existing tests. None was removed or weakened. Two e2e assertions were made robust against a React streaming race (§72).

## 4. Original physical tenancy requirement

The original requirement asked for a separate database per household. Phases 0–4 delivered **logical** isolation instead: one shared database with `household_id` and RLS.

Phase 4 assessed physical tenancy and deferred it (`PHYSICAL_TENANCY_PHASE_4_5_PROPOSAL.md`). Phase 4.5 implements it as database-per-household on the same server. This is the free, local-first variant; separate servers would need paid or extra infrastructure.

## 5. Previous shared database architecture

- **Storage:** a single database (`jk_dev`) with every table carrying `household_id`.
- **Isolation:** RLS policies keyed on JWT-like claims (`sub`, `hid`, `hrole`) set transaction-locally.
- **Roles:** Phase 4 restricted roles (`authenticated`, `jk_service`, `jk_maintenance`), with logins `jk_app` and `jk_worker`.
- **Weak points:**
  - all SECURITY DEFINER functions were owned by the superuser `postgres`;
  - one flawed policy or function could expose every household.

## 6. Selected multi-database architecture

```mermaid
flowchart TB
  subgraph Server["One PostgreSQL 16 server (this laptop)"]
    direction LR
    CP[("Control plane<br/>e.g. jk_control / jk45_control_test<br/>identities · memberships · invitations · consent<br/>device registry + generations · tenancy registry · jobs<br/>encrypted credentials · platform projections")]
    subgraph HH["Household databases (one per household)"]
      A[("jk_t_&lt;16hex&gt; A<br/>readings · alerts · commands<br/>notifications · practice · audit<br/>hourly summaries · quarantine")]
      B[("jk_t_&lt;16hex&gt; B")]
      C[("jk_t_&lt;16hex&gt; C")]
    end
  end
  Web["Web process (jk_app)"] -->|auth, membership, registry| CP
  Web -->|tenant router, runtime login of THAT household| A & B & C
  Worker["Worker (jk_worker, jk_provisioner)"] -->|jobs, projections| CP
  Worker -->|maintenance login of THAT household| A & B & C
  Worker -->|CREATE DATABASE / ROLE| HH
```

The components, the ownership matrix and the state machine are in [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md) §1–§3.

## 7. Architectural alternatives and trade-offs

| Option | Isolation | Cost / operations | Decision |
|---|---|---|---|
| Shared tables + RLS (Phase 4) | logical | lowest | kept as the default `shared` mode |
| Schema per household | namespace only; same CONNECT and catalog | low | rejected: little gain over RLS |
| **Database per household, one server** | separate catalog, roles, CONNECT, files; per-household backup | moderate: one pool per household, N migrations | **selected**, free and local |
| Server or cluster per household | strongest | paid / heavy for an academic prototype | out of scope; documented as a Phase 5+ option |
| Managed (Supabase) project per household | strong | paid beyond the free tier; no local equivalent | not compatible with the free constraint (§86) |

**What this choice costs:**
- no cross-household SQL, so platform figures need projections;
- no distributed transaction, so writes go through an outbox and generations;
- per-household connections;
- N schema migrations.

## 8. Database-per-household proof of concept

`tests/tenancy/isolation.test.ts`, the first test, provisions **three real, distinct PostgreSQL databases with distinct logins** and proves the following:
- each household's login can connect to its own database and sees its own identity;
- `CONNECT` to the others is refused (`42501`);
- a household's password does not work for another household's login;
- household logins cannot connect to the control plane;
- household logins cannot create databases or roles, assume the owner, or bypass RLS;
- the provisioner is not a superuser and cannot create superuser or BYPASSRLS roles;
- the data of each database stays in that database;
- a failed connection to one household does not block another.

This runs on every `npm test`.

## 9. Control-plane schema

Migrations `20261203000014_phase4_5_control_plane.sql` (registry, jobs, credentials, maintenance, projections, generations, registration trigger) and `20261203000015_phase4_5_platform_projections.sql` (mode-exclusive platform functions). Details: [TENANT_DATABASES.md](../database/TENANT_DATABASES.md) §1.

## 10. Household database schema

`supabase/tenant/0001_tenant_baseline.sql` uses the same table names and columns as shared mode, so the existing queries and analytics run unchanged. It adds:
- quarantine;
- the `jk_tenant` schema (identity, schema_migrations, attach/release, snapshot, research hours);
- identity CHECKs.

Details: [TENANT_DATABASES.md](../database/TENANT_DATABASES.md) §2.

## 11. Table ownership matrix

See [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md) §2.

In short:
- **Control plane:** identity, membership, consent and the device registry.
- **Household database:** readings, quarantine, alerts, acknowledgements, commands, notification logs, practice sessions, household audit and hourly summaries.
- **Platform:** aggregate projections only.

## 12. Authoritative data sources

| Fact | Authority | Copies |
|---|---|---|
| who is a member, with which role | control plane | none (re-checked per transaction) |
| which household a device belongs to | control plane `devices` + `assignment_generation` | household `devices` history row (generation-gated) |
| readings, alerts, commands | household database | platform projections hold aggregates only |
| research consent | control plane | none |
| platform figures | household database (`jk_tenant.platform_snapshot`) | `platform_tenant_*`, versioned and labelled with freshness |

## 13. Household provisioning lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: create_household() registers + queues job (same transaction)
  pending --> provisioning: worker claims (FOR UPDATE SKIP LOCKED, lease)
  provisioning --> applying_schema: CREATE DATABASE, roles, REVOKE CONNECT FROM PUBLIC
  applying_schema --> validating: supabase/tenant/*.sql as <db>_o, bind_identity
  validating --> ready: identity, grants, CONNECT, logins, encrypted credentials verified
  provisioning --> failed: error (attempts, back-off, last_error_code)
  applying_schema --> failed
  validating --> failed
  failed --> provisioning: retry (job retry / tenancy provision <id>) resumes idempotently
  ready --> upgrade_required: schema version behind / migration failed
  upgrade_required --> ready: tenancy migrate
  ready --> archived: household archived (database KEPT, never dropped)
```

**What was verified:**
- registration through the trigger (`database-mode.test.ts`);
- resumable provisioning after a failure, and idempotent re-runs (`isolation.test.ts`, `credentials.test.ts`);
- a provisioning job processed by the queue (benchmark Scenario C, §62).

## 14. Secure tenant router

`src/lib/server/tenancy/router.ts` (`tenantUserTx`, `tenantServiceTx`, `tenantReadiness`), with `household.ts` providing the mode-aware wrappers used by the existing services. For each transaction it:
1. resolves membership in the control plane;
2. loads the registry and the runtime credential;
3. checks status and schema version;
4. takes a pooled connection keyed by database and credential version;
5. runs `SET LOCAL ROLE jk_tenant_user` or `jk_tenant_service`;
6. sets the claims;
7. compares the identity;
8. runs the callback.

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web (route handler)
  participant C as Control plane
  participant P as Pool manager
  participant T as Household DB
  B->>W: request (session cookie)
  W->>C: session → user; membership(user) → household, role
  alt no membership
    W-->>B: 403 (no fallback)
  end
  W->>C: registry(household): status, schema_version, credential (encrypted)
  alt not ready / upgrade required / mode mismatch
    W-->>B: 503 TENANT_NOT_READY / TENANT_UPGRADE_REQUIRED / TENANCY_MODE_MISMATCH
  end
  W->>P: acquire(database, credential version)
  P->>T: BEGIN; SET LOCAL ROLE jk_tenant_user; set claims {sub, hid, hrole}
  T-->>W: jk_tenant.identity = household? (else TENANT_IDENTITY_MISMATCH)
  W->>T: queries (RLS applies)
  T-->>W: COMMIT
  W-->>B: response
```

## 15. Tenant identity validation

Every household database holds an immutable `jk_tenant.identity` row (household id, database name, `is_test`). Every routed transaction compares it with the expected household; a mismatch gives `TENANT_IDENTITY_MISMATCH`.

`bind_identity` adds `household_id = <this household>` CHECK constraints to every household table, so even the database's own service role cannot insert another household's rows. This is tested.

## 16. Database naming

`jk_t_` + the first 16 hex characters of SHA-256(household id), computed by the server and never taken from input. Test databases use `jk_tt_`, and scratch restores `jk_tr_<16hex>_<6hex>`. Each household also has:
- an owner, `<db>_o`;
- a runtime login named after the database;
- a maintenance login, `<db>_m`.

Names are validated by a strict regular expression (`naming.ts`) and are always quoted as identifiers.

## 17. Database roles

```mermaid
flowchart TB
  SU["postgres (superuser)<br/>one-time setup and migrations only"]
  OWN["jk_owner (NOLOGIN, no attributes)<br/>owns control-plane objects"]
  PROV["jk_provisioner (LOGIN, CREATEDB, CREATEROLE, not superuser)"]
  APP["jk_app (LOGIN, NOINHERIT)"] --> AUTH["authenticated"] & SVC["jk_service"]
  WRK["jk_worker (LOGIN)"] --> MNT["jk_maintenance"]
  PROV --> PRG["jk_provisioning"]
  subgraph Per household database
    O["jk_t_x_o (NOLOGIN owner)"]
    RT["jk_t_x (LOGIN runtime, NOINHERIT)"] --> TU["jk_tenant_user"] & TS["jk_tenant_service"]
    MT["jk_t_x_m (LOGIN maintenance, NOINHERIT)"] --> TM["jk_tenant_maint"]
  end
  PROV -. "SET ROLE (admin of roles it created)" .-> O
  SU -. adopt-ownership .-> OWN
```

## 18. Credential storage

- `public.tenant_credentials` stores the key id, a 12-byte IV, the ciphertext and a 16-byte tag, using AES-256-GCM.
- The AAD is `household|purpose|version`.
- Keys come from `TENANT_SECRET_KEYS`.
- Read access is limited by column and by RLS:
  - `jk_service` can read only the runtime rows;
  - the worker reads the maintenance rows.

```mermaid
flowchart LR
  G["provisioner: 32 random bytes"] --> V["SCRAM-SHA-256 verifier (client-side)"] --> R["ALTER ROLE … PASSWORD '<verifier>'"]
  G --> E["AES-256-GCM(key v1, IV, AAD=hid|purpose|version)"] --> T[("tenant_credentials (ciphertext only)")]
  T --> D["router decrypts in memory → pool keyed (db, version)"]
  K["TENANT_SECRET_KEYS (environment, outside DB and repo)"] --> E & D
```

See [TENANT_DATABASE_SECURITY.md](../security/TENANT_DATABASE_SECURITY.md) §2 for the limitation: a compromised web process holding the key can decrypt every household's **runtime** credential.

## 19. Credential rotation

`tenancy rotate <id>`:
- sets new passwords and increments the version;
- retires the old rows;
- causes the pools for the old version to drain.

`tenancy rewrap` re-encrypts under the active key. It is idempotent, and undecryptable rows are reported and skipped.

Tests (`credentials.test.ts`):
- the old password fails with `28P01`;
- the new one works;
- the router uses the new version;
- rewrap moves every non-failed credential to `t2`;
- a corrupted credential is reported, not fatal.

## 20. Database connection isolation

CONNECT is revoked from PUBLIC on every household database and granted only to its two logins and the provisioner. The tests prove that it is refused for other households' logins and for the web login (§8, §67).

## 21. Connection pool management

```mermaid
stateDiagram-v2
  [*] --> opening: acquire(db, version) and slot available (global semaphore ≤ 20)
  opening --> active: connect OK (≤ 2 connections, statement_timeout)
  opening --> backoff: connect failed → fail fast 2 s … 60 s (TENANT_UNAVAILABLE)
  backoff --> opening: window over
  active --> idle: refs = 0
  idle --> active: reuse
  idle --> closed: idle ≥ 60 s, or LRU eviction when 16 pools cached
  active --> draining: credential version superseded
  draining --> closed: refs = 0
  note right of active: never evicted while refs > 0
```

Limits and their environment variables are in [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md) §2 and §6. `tests/unit/tenant-pools.test.ts` covers:
- reuse;
- the limits;
- LRU eviction;
- idle close;
- saturation;
- back-off;
- version drain.

## 22. Cross-database authorization

The control plane decides; the household database enforces again with RLS and identity checks. There is no cross-database SQL. Details: [TENANT_DATABASE_SECURITY.md](../security/TENANT_DATABASE_SECURITY.md) §4.

## 23. Membership consistency

Membership exists only in the control plane and is read for every household transaction. Removing a member, transferring the administrator role and archiving a household take effect on the next request. Test: "membership removal takes effect on the very next request (fail closed)".

## 24. Session revocation

Sessions remain control-plane objects, so Phase 2's revocation (password change signs out other sessions; account switching) is unchanged. The production e2e tests in `household-security.spec.ts` pass on the final build (§72).

## 25. Device authentication

Devices still authenticate against the control-plane device registry, with an HMAC over the stored credential hash. The household and generation are read from the registry, never from the request.

## 26. Tenant-aware telemetry

See the diagram in [TENANT_ROUTING_AND_PROVISIONING.md](../architecture/TENANT_ROUTING_AND_PROVISIONING.md) §5. `src/lib/server/tenancy/devices.ts` handles it as follows:
- uploads are written in one household transaction, and the device is acknowledged only after that commit;
- duplicates are handled by the same `(device, boot, sequence)` uniqueness as before;
- readings from an unpaired device are discarded in database mode;
- the control plane keeps only a throttled contact projection (last seen, firmware, sample interval). It never holds readings.

Test: "telemetry, alerts and commands are stored in the device's household database only".

## 27. Device reassignment

```mermaid
sequenceDiagram
  participant C as Control plane
  participant A as Household A DB
  participant B as Household B DB
  participant D as Device
  C->>C: unpair from A: generation g → g+1, job device_release(A, releasedAt) (same tx)
  C->>A: worker: release_device(g): readings sampled after releasedAt → quarantine after_release
  C->>C: pair to B: generation g+2, job device_attach(B)
  D->>C: upload (registry says B, g+2)
  C->>B: attach_device(g+2) if missing, insert readings (g+2)
  Note over A: A keeps its history (released row g); never receives B's readings
  Note over B: readings sampled before pairing (−60 s grace) → quarantine before_assignment
```

The tests cover:
- routing to the new household;
- quarantining unattributable readings;
- a racing upload after release, which goes to `generation_mismatch`;
- release with a release time, which goes to `after_release`.

## 28. Alert routing

Alerts are created **inside the household database**, by the same ingestion transaction that stores the readings: `DEVICE_OFFLINE` comes from the offline sweep, and the rest from the device's events. Notifications are logged there too.

```mermaid
flowchart LR
  U["upload (household B, generation g)"] --> T["household B transaction: readings + alert_events + notification_logs"]
  S["offline sweep (worker)"] -->|for each ready household| O["DEVICE_OFFLINE in that household DB"]
  T --> N["push / in-app delivery (household members from control plane)"]
  T -.aggregates only.-> P["platform projections (incident counts, ack delays)"]
```

Test: "the offline sweep opens DEVICE_OFFLINE in the device's household database".

## 29. Command routing

```mermaid
sequenceDiagram
  participant M as Household member (admin)
  participant W as Web
  participant C as Control plane
  participant T as Household DB
  participant D as Device
  M->>W: request shut-off
  W->>C: membership + role; device in this household? generation g
  W->>T: ensure attached (g); public.request_shutoff(device, g) → device_commands
  alt history row newer than g
    T-->>W: DEVICE_REASSIGNED (409), nothing written
  end
  D->>W: poll commands (HMAC) → routed by registry to T
  D->>W: acknowledgement → command_acknowledgements in T
```

System administrators have **no** command path: the platform cannot control valves, and remote reopening does not exist. Neither changed.

## 30. Cross-database consistency

There is no distributed ACID. Consistency comes from:
- the outbox (`tenant_jobs` written in the same transaction);
- idempotent, generation-gated application;
- re-checking membership on every transaction;
- versioned, replace-by-key projections.

```mermaid
flowchart LR
  subgraph "Control-plane transaction"
    X[state change: household created / device paired / unpaired] --> J[(tenant_jobs outbox row)]
  end
  J -->|worker claims, lease, retries with back-off| H[household DB: idempotent apply, generation-gated]
  H -->|failure| J
  H -->|snapshot version = clock µs| P[(platform projection: replace-by-key, older versions ignored)]
```

## 31. Outbox or synchronization architecture

The outbox is `tenant_jobs`:
- each job has a kind, an idempotency key, attempts, a lease owner and expiry, and `run_after`;
- jobs are claimed with `FOR UPDATE SKIP LOCKED`;
- an expired lease can be re-claimed;
- a failure records `last_error_code` and backs off.

`tenancy retry-job <id>` re-queues a job. Synchronisation of platform figures is pull-based: the worker reads `jk_tenant.platform_snapshot()` from each household.

## 32. Per-household hourly aggregation

The Phase 4 rollup code (dirty-hour marks, batch processing, resumable backfill, rollup-aware retention) runs **inside each household database** through the maintenance login. Its entry points are `rollupTenant`, `backfillTenant` and `retentionTenant` in `maintenance.ts`. `maintenancePass` processes due households with bounded concurrency, records results in `tenant_maintenance`, and backs off per household (30 s doubling, up to 1 h).

```mermaid
flowchart LR
  I[insert readings] --> D[(sensor_hourly_dirty)]
  W[worker maintenancePass] -->|per due household, concurrency ≤ 8| R[rollupTenant: batches within budget]
  D --> R --> H[(sensor_hourly)]
  R -->|ok / partial / failed| M[(tenant_maintenance: status, failures, next_attempt_at)]
```

## 33. Raw and aggregate equivalence

Household analytics uses summaries for complete, clean, processed hours and raw readings for everything else, unchanged from Phase 4. The equivalence tests (deep equality, raw vs hybrid) run in shared mode (`tests/integration`). `maintenance.test.ts` repeats them in a household database:
- peaks are preserved;
- missing hours are reported as missing, not as zero;
- availability is computed the same way.

## 34. Platform aggregate projections

The tables are `platform_tenant_snapshots`, `_hours`, `_incidents`, `_ack_delays` and `_notifications`. They hold counts, availability, quality counters and incident and acknowledgement-delay summaries per household and hour, and **no readings**. The Phase 4 platform functions read them only in database mode (`tenancy_is_database()`), so figures are never counted twice.

## 35. Aggregate synchronization

```mermaid
sequenceDiagram
  participant W as Worker
  participant T as Household DB (maintenance login)
  participant C as Control plane (jk_maintenance)
  W->>T: jk_tenant.platform_snapshot(since) — one consistent snapshot, version = clock µs
  W->>C: applySnapshot: identity must match; version ≤ stored → stale_ignored
  W->>C: replace-by-key rows for that household (single transaction)
  C-->>W: freshness: fresh (< 2 h) / stale / missing
```

Tests (`maintenance.test.ts`, `platform.test.ts`):
- a duplicate sync changes nothing;
- an older version is ignored;
- a snapshot claiming another household is refused;
- stale households are labelled.

The benchmark measures sync latency and stale recovery (§65).

## 36. Research consent

```mermaid
sequenceDiagram
  participant S as System admin
  participant W as Web
  participant C as Control plane
  participant T as Consenting household DBs
  S->>W: research export (purpose)
  W->>C: platform_research_consenting() → households
  loop each household
    W->>T: jk_tenant.research_hours(range) (service role)
  end
  W->>C: platform_research_still_consenting() → drop withdrawn
  W->>W: device ids → salted 12-hex hashes (salt per export)
  W->>C: platform_record_research_export(purpose, counts, unavailable)
```

In database mode, `platform_research_dataset` refuses to run (`USE_TENANT_RESEARCH_EXTRACTION`), so the shared path cannot be used by mistake.

## 37. Research privacy

The export contains:
- hourly aggregates only;
- no household ids, names, devices or users;
- per-export pseudonyms.

Phase 4's small-cohort suppression applies. Households that could not be reached are counted (`unavailable`) and never silently omitted. Tests are in `platform.test.ts`.

## 38. Data migration planning

`legacy.ts` steps `discover` and `plan` are read only. They report:
- households, row counts and target names;
- the registry state;
- blockers, such as devices without a household and missing roles.

See [TENANT_DATABASES.md](../database/TENANT_DATABASES.md) §4.

## 39. Legacy migration implementation

```mermaid
flowchart LR
  D[discover<br/>read only] --> P[plan<br/>read only] --> V[provision<br/>registry + job, resumable] --> C[copy<br/>per household, one tenant tx,<br/>rows as JSON text] --> X[validate<br/>counts + md5 fingerprints, UTC]
  X -->|any difference| C
  X --> CO{cutover<br/>--confirm, global only}
  CO --> DB[mode = database<br/>jk_service revoked on shared household tables]
  DB -->|problem| RB[rollback --confirm<br/>mode = shared, grants restored<br/>household DBs kept]
```

The CLI is `npm run tenancy -- legacy-migrate <step> …`. It refuses `jk_dev`, and any database in `TENANCY_PROTECTED_DATABASES`, unless the approved adoption procedure explicitly removes that protection.

## 40. Migration validation

Each table is checked by row count and by an md5 fingerprint of the ordered row texts (`timezone = UTC`, intersecting columns). This caught a real defect during development: copying through JavaScript `Date` truncated microseconds. Rows now travel as JSON text.

## 41. Cutover strategy

Cutover is **global only**, because one process cannot serve some households from shared tables and others from their own databases without the mixing that Phase 4.5 forbids. It:
- requires `--confirm <database name>`;
- re-validates every household;
- is a single control-plane transaction.

A per-household cutover is refused. This is tested.

## 42. Rollback and recovery

Rollback restores `shared` mode and the `jk_service` grants. Household databases are kept. **Writes made after the cutover exist only in the household databases** and are not copied back; this is documented and tested.

Recovery of a failed migration step consists of:
- re-running the step (idempotent);
- or restoring the pre-migration `pg_dump` of the control database ([PHASE4_5_DEV_DATABASE_UPGRADE.md](../setup/PHASE4_5_DEV_DATABASE_UPGRADE.md), stage 0).

## 43. Household backup

`tenancy backup <id> --out <dir>` produces two files:
- `<db>_<timestamp>.dump`, from `pg_dump -Fc --role <db>_o`;
- `<…>.manifest.json`, recording the household, database, schema version, sizes, SHA-256, PostgreSQL version and time.

The archive contains that household's private data: store it like the data itself. `/backups/`, `*.dump` and manifests are git-ignored.

## 44. Household restoration

```mermaid
flowchart TB
  F[archive + manifest] --> H{SHA-256 matches?}
  H -->|no| X[refuse]
  H -->|yes| S[restore into scratch jk_tr_… as owner role]
  S --> V[validate: identity = manifest household, schema version, no superuser-owned objects, row counts]
  V -->|verify only| DS[drop scratch]
  V -->|--replace exact name| R[block connections on target, wait ≤ 90 s for sessions to end — never force-terminate]
  R --> DR[drop target as owner] --> RC[recreate empty, restore again, validate again] --> OK[ready]
```

Test (`backup-legacy.test.ts`, "backs up as the owner role, verifies in a scratch database, rejects tampering, and replaces one household"):
- the manifest has the right counts and contains no password;
- verification restores into `jk_tr_…` with matching identity and counts, finds nothing superuser-owned, and drops the scratch database;
- a tampered archive is refused (`BACKUP_CHECKSUM_MISMATCH`) before anything is restored;
- replacement without the exact database name is refused (for example `jk_dev`);
- replacement restores the backed-up rows, so a write made after the backup is gone;
- the database-level ACL, owner, connection limit and settings are identical after replacement;
- the live runtime credential still works, another login is still refused, and PUBLIC still has no CONNECT.

## 45. Schema migration management

Household schema files are versioned, checksummed and applied as the owner role, per household, under an advisory lock. The router refuses a stale version. See [TENANT_DATABASES.md](../database/TENANT_DATABASES.md) §3.

```mermaid
flowchart LR
  F["supabase/tenant/NNNN_*.sql (frozen once shipped)"] --> L["tenancy migrate --all"]
  L --> A["household A: lock → SET ROLE owner → apply → record checksum"] --> RA[ready v+1]
  L --> B["household B: failure → rolled back"] --> UB["upgrade_required (router refuses: 503)"]
  L --> C["household C …"]
```

`tests/tenancy/tenant-migrations.test.ts` uses a fake version 2 to cover:
- applying it per household;
- idempotence;
- owner-owned objects;
- full rollback of a failing version 3;
- refusal of an edited historical migration.

## 46. Non-superuser function ownership

`tenancy adopt-ownership` (`ownership.ts`) transfers every object in `public`, `auth`, `jk_meta` and `local_auth` to `jk_owner`. That covers tables, sequences, views and functions, including **all** SECURITY DEFINER functions. Extension members stay with their extension, and `jk_owner` is granted EXECUTE on them. `jk_owner` is NOLOGIN with no attributes.

`db:migrate` re-applies the adoption after migrating an adopted database. The whole `npm test` suite runs on adopted databases, and an invariant test checks that nothing is superuser-owned.

**Remaining elevated operations:** the one-time setup and control-plane migrations, which run as the database owner, and the provisioner's CREATEDB/CREATEROLE.

## 47. Service-role restrictions

In database mode, `applyServiceModePrivileges` revokes all `jk_service` privileges on the control plane's `sensor_readings`, `alert_events`, `alert_acknowledgements`, `device_commands`, `command_acknowledgements` and `notification_logs`. Rollback, or `service-privileges shared`, restores them. Test: "in database mode jk_service cannot read or write the control plane's household-data tables".

## 48. CONNECT privilege hardening

- **Household databases:** PUBLIC is revoked at creation. This is tested.
- **Project test databases** (`jk_test`, `jk45_control_test`, `jk_upgrade`, `jk_e2e`): PUBLIC is revoked by the test setups.
- **Other databases on the server:** the test "records (without connecting) whether databases outside this project still grant PUBLIC CONNECT" lists them and changes nothing. `jk_dev` still grants PUBLIC CONNECT, and the change is stage 3 of the approved adoption.

## 49. Test-role security

- The test logins (`jk_provisioner_t45`, `jk_app_t45`, `jk_worker_t45`, `jk_app_test`, `jk_worker_test`, `jk_app_e2e`) are disabled (`NOLOGIN`) in teardown.
- Cleanup drops only allow-listed, identity-confirmed test databases ([TENANT_DATABASE_SECURITY.md](../security/TENANT_DATABASE_SECURITY.md) §5).
- The CLI refuses `jk_dev`.

## 50. Worker scheduling

`npm run tenancy -- worker` is a loop; `worker --once` runs a single pass. Each pass:
- processes provisioning jobs (provisioner credentials);
- processes device jobs;
- runs `maintenancePass`, which covers rollups and sync;
- runs the offline sweep.

Windows Task Scheduler instructions are in [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md) §4. The task was documented, **not registered** on this computer. No Redis, Kafka, Kubernetes or paid scheduler is used.

## 51. Maintenance recovery

```mermaid
stateDiagram-v2
  [*] --> due
  due --> running: maintenancePass picks household (next_attempt_at ≤ now)
  running --> ok: rollup + sync succeed → failures = 0
  running --> failed: error → failures + 1, next_attempt = now + 30 s × 2^failures (≤ 1 h)
  failed --> due: back-off elapsed
  ok --> due
  note right of failed: other households continue; the system health page shows failures per household
```

Tests:
- an unreachable household is skipped with a recorded error while the others succeed;
- recovery resets the counter (`maintenance.test.ts`);
- benchmark Scenario C covers failure isolation.

## 52. Retention behavior

Retention is unchanged from Phase 4: raw readings are deleted only for hours that have been summarised, and a dry run comes first. It now runs per household (`tenancy retention <id> --days N [--execute]`). Scenario E measures the dry run.

## 53. System administrator improvements

- **System health:** a new "Household databases" section, shown in database mode, with:
  - counts by state;
  - jobs and keys;
  - pool statistics;
  - per-household anonymous reference, state, schema version, sync freshness, size and failures;
  - the relevant maintenance commands as **copyable commands** (comments stripped when copied).
- **API:** `/api/system/tenancy`.
- **Phone layout:** metric cards are two-column on phones (`grid-cols-2`, smaller padding and text) on the four metric pages.
- **Provenance:** device provenance labels are kept (physical / device test / practice / demonstration).
- **Charts:** chart semantics are unchanged.
- **Privacy:** no database names, logins or credentials are shown. This is tested in `platform.test.ts`.

## 54. Tutorial verification

All eight platform tutorials (Overview, Households, Devices, Analytics, Notifications, Research, System health, Reports) are driven in the production browser by `tests/e2e/phase4-5-tutorials.spec.ts`. The System health tutorial gained a fourth step, "Household databases", which explains:
- readiness;
- schema version;
- synchronisation freshness;
- maintenance failures;
- privacy boundaries;
- backup limits.

Tutorial focus now returns to the element that opened the tour (usually "Show me around").

**What each test checks:**
- start on the first visit, Next, Back, arrow keys and the final button;
- each step highlights its marked element, or shows the centred card if that element is absent;
- the tutorial is not forced again;
- Replay, Escape and close (×) work;
- focus returns after closing;
- the popover is placed inside the viewport, at 1280×900 and 390×844;
- Kannada and Hindi, with reduced motion;
- tapping outside ends a tour.

**Result:** not recorded as a separate figure in Phase 4.5. `tests/e2e/phase4-5-tutorials.spec.ts` is part of the production browser suite, which passed at `f3e7a37` (Phase 5 baseline: 71 passed, 4 skipped) and again on the Phase 5 and Phase 5.1 final code.

**Not covered:** native-speaker review of the Kannada and Hindi texts, and a manual screen-reader pass. Neither was performed.

## 55. English, Kannada and Hindi support

All new strings (`plat.tn.*`, status labels, `common.copyFailed`, the new tutorial step) exist in `en`, `kn` and `hi`. The existing message-parity tests pass. The Kannada and Hindi texts were written by the implementer; **native-speaker review remains a manual requirement**.

## 56. Accessibility

- **Unchanged:** the existing axe checks in e2e, the contrast checks and the larger-text mode.
- **New:**
  - copy buttons have labels and announce failure;
  - tour focus returns to the opener;
  - the tenancy table has headers and is horizontally scrollable on phones.
- **Not done:** a manual screen-reader test (NVDA/TalkBack).

## 57. Responsive design

The phase4-system responsive sweep (320–1440 px, landscape, larger text) passes on the final build. Metric grids are two-column on phones. The tutorial positions were checked at 390×844 and 1280×900.

## 58. Dependency changes

**None.** No packages were added or upgraded. The only `package.json` change is the new `tenancy` script. Backup uses the PostgreSQL client tools already installed with PostgreSQL 16.

## 59. Database benchmark methodology

`scripts/bench-tenancy.ts` ran **once, alone**, with no browser suite, no other tests and no build running. It used the throwaway harness: control plane `jk45_control_test` and test household databases `jk_tt_…`, which teardown removes, also disabling the test logins.

- **Data:** synthetic readings, at 2.5 s intervals (the firmware rate) for Scenario B and 10 s for C.
- **"Cold":** means a new pool or a first call. PostgreSQL was not restarted and OS caches were not flushed.
- **Statistics:** median, and p95 where n ≥ 20; n is reported with every figure.
- **Raw output:** `docs/database/benchmarks/phase4-5-tenancy-benchmark.json`.
- **Environment:** Node v24.20.0, Windows_NT 10.0.26300, 13th Gen Intel(R) Core(TM) i5-1345U (12 logical cores), 16.7 GB RAM (3.3 GB free at start), PostgreSQL 16.16, max_connections 100, shared_buffers 128MB. Pool limits: 2 per household, 16 cached pools, 20 household connections in total, idle 60000 ms, acquire timeout 5000 ms, statement timeout 15000 ms, failure back-off 2000 ms. Measured 2026-12-07T16:54:15.503Z.

## 60. Database benchmark results

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

| Scenario | Measurement | Result |
|---|---|---|
| A: one household, 34,560 readings | provisioning (create database, roles, schema) | 5240 ms |
| A | empty household database size | 9.15 MB |
| A | household status, first call on a new pool | 954 ms |
| A | household status, warm | median 65.7 ms, p95 88.2 ms, max 90.4 ms (n = 30) |
| A | 24-hour analytics | median 373 ms, max 716 ms (n = 10) |
| B: one household, 1,036,800 readings (30 days at 2.5 s) | seeding | 203,439 ms |
| B | hourly rollup of 720 hours | 12,707 ms (81,590 readings/s) |
| B | 7-day analytics, hourly summaries + raw | median 108.1 ms, max 1055.1 ms (n = 5) |
| B | 7-day analytics, raw only | median 1433.3 ms, max 1459.8 ms (n = 3) |
| B | 30-day analytics, hourly summaries + raw | median 100.8 ms, max 109.1 ms (n = 5) |
| B | 30-day analytics, raw only | failed: QUEUE_TIMEOUT (not completed within the pool's acquire window) |
| C: 25 households | provisioned through the job queue | 25 of 25 ready; per household median 3703.6 ms, p95 4622.2 ms, max 4825.7 ms (n = 27); queue total 97,503 ms |
| C | 24-hour analytics for all 25 at once | 6,421 ms wall, 0 failed |
| C | household status for all at once | 1,192 ms wall, **9 failed** (likely pool saturation, §62) |
| D: 27 households | rollup + platform sync pass | 10,343 ms |
| D | sync-only pass | 7,808 ms (289 ms per household), 0 failures |
| E: maintenance | | not in the recorded file |

Reference recorded in the file: Phase 4 report (same machine, shared mode, 1,036,800 readings): 30-day 8,438 ms raw -> 68 ms hybrid; 7-day 1,630 ms -> 50 ms (medians).

## 61. Tenant routing performance

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

- Routed `select 1` on a warm household pool: median 9.5 ms, p95 14.1 ms, max 18.3 ms (n = 50).
- The same on the control plane: median 4.6 ms, p95 6.4 ms, max 9.9 ms (n = 50).
- Routing therefore added about 4.9 ms (median) per warm transaction on this machine (membership lookup, role switch, identity check).
- Opening a new household pool (`select 1`): median 159.3 ms, max 195.8 ms (n = 10).

## 62. Connection pool benchmark

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

- Peak household connections during the 25-household bursts: 32 (the router's global limit is 20; the count is server-wide and includes the benchmark's own connections).
- After the bursts: 16 cached pools, 50 evictions, 9 saturation events. The 9 failed status calls in the 25-household burst equal the 9 saturation events in number. The failure codes themselves were not recorded, so pool saturation (`TENANT_POOL_SATURATED`, a 503 refusal instead of unbounded queuing) is the likely cause, not a proven one.
- After idle eviction: 0 cached pools.
- Failure isolation: one household database was closed to connections. Recorded: its own request **did not fail**; 14 of the other 24 requests succeeded in the same burst. Repeated requests for it afterwards: median 16.4 ms, max 18.7 ms (n = 5).
- **Phase 5.1 follow-up.** The recorded isolation figures did not show clean isolation. Phase 5.1 reproduced the case in a test and found that a database closed to connections (SQLSTATE 55000) escaped the router as a raw error instead of `TENANT_UNAVAILABLE`. It was fixed in commit `37159fc`; the new test checks that only the closed household fails, that it fails fast, and that it recovers.

## 63. Storage overhead

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

- Empty household database: 9.15 MB.
- Household database with 1,036,800 readings: 363.1 MB, of which raw readings 353.23 MB and hourly summaries 0.35 MB.
- All test household databases at that point: 681.35 MB.

## 64. Aggregation performance

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

- Hourly rollup of 720 hours (1,036,800 readings) in 4 batches: 12,707 ms, 81,590 readings per second.
- 30-day analytics: 100.8 ms median with summaries; the raw-only path did not complete (QUEUE_TIMEOUT).
- 7-day analytics: 108.1 ms median with summaries, versus 1433.3 ms raw.

## 65. Platform synchronization performance

Values below are copied from the benchmark file recorded during Phase 4.5 (`docs/database/benchmarks/phase4-5-tenancy-benchmark.json`, measured 2026-12-07T16:54:15.503Z). They were filled into this report in Phase 5.1; nothing was re-measured or adjusted.

- One rollup + sync pass over 27 households (concurrency 4): 10,343 ms; sync only: 7,808 ms (289 ms per household); 0 failures.
- Replaying the sync changed nothing: 1,344 snapshot rows covering 1,287,360 readings before and after (identical: True).
- Platform pages reading the synchronised projections: overview median 10.6 ms, max 69.3 ms (n = 10); device hours, 7 days median 71.8 ms, max 285.7 ms (n = 10); infrastructure median 11.8 ms, max 25.5 ms (n = 10); research summary, 30 days median 28.7 ms, max 68.9 ms (n = 5).
- Stale-household recovery: 1 stale household became fresh in 1,385 ms (27 fresh and 0 stale afterwards).
- Worker memory: 148.41 MB resident, +42.41 MB during the passes.

## 66. Security testing

| Area | Tests |
|---|---|
| CONNECT, logins, attributes, provisioner limits | `isolation.test.ts` (15 tests) |
| routing, membership, readiness, schema gate, device paths | `database-mode.test.ts` |
| credentials, rotation, re-wrap, AAD, mode mismatch | `credentials.test.ts` |
| projections, research consent, no secrets in APIs | `platform.test.ts` |
| ownership invariant, `jk_service` restriction | `isolation.test.ts` |
| backup tamper, restore validation, legacy cutover guards | `backup-legacy.test.ts` |
| Phase 2–4 security suites (RLS, sessions, CSRF, audit, roles) | unchanged, all pass |

## 67. Tenant isolation testing

See §8 and [TENANT_DATABASE_SECURITY.md](../security/TENANT_DATABASE_SECURITY.md) §1. Each run creates its own test household databases and removes them afterwards.

## 68. Provisioning tests

- registration through the trigger;
- the job queue;
- the full state machine to `ready`;
- resume after a failure;
- idempotent re-provisioning;
- validation of identity, grants and CONNECT;
- encrypted credentials only;
- a household that is not ready fails closed while the others work.

## 69. Migration tests

- **Legacy migration** (`backup-legacy.test.ts`): discover, plan, provision, copy, validate (including detecting a shared write after the copy), refusal of per-household cutover, global cutover, rollback, device history across households, and the lab device staying in the control plane.
- **Household schema migrations** (`tenant-migrations.test.ts`).
- **Control-plane migrations:** the existing upgrade test (`jk_upgrade`) applies 0001→0015.

## 70. Backup and restoration tests

See §44. All of it ran on test households. The production backup CLI was **not** run against `jk_dev` households.

## 71. Unit and integration test results

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The earliest recorded run of the Phase 4.5 final code is the Phase 5 baseline at `f3e7a37` (the Phase 4.5 code with only previously uncommitted Phase 4.5 files added; Phase 5 report §4): `npm test` **360 / 360 passed**.

## 72. Production browser tests

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The earliest recorded run of the Phase 4.5 final code is the Phase 5 baseline at `f3e7a37` (the Phase 4.5 code with only previously uncommitted Phase 4.5 files added; Phase 5 report §4): **71 passed, 4 skipped** (screenshot specs gated by `SHOTS=1`), 22.6 min. Phase 5.1 added a browser suite in database mode (`npm run test:e2e:tenancy`); see the master report.

The browser suite runs the application in **shared** mode against `jk_e2e`, as the restricted login `jk_app_e2e`. **No browser run was made in database mode.** The database-mode server paths (router, services, device routes, platform functions) are exercised by the integration tests in `tests/tenancy`, which call the same server modules the route handlers use.

Flake fixes made during this phase (assertions unchanged in substance):
- **Streaming duplicates:** React's streaming reveal can briefly leave a hidden and a visible copy of a streamed section. Three assertions now check that exactly one *visible* copy exists, and then that exactly one copy exists in total.
- **Tutorial overlay:** `phase4-system.spec.ts` cleared **all** tutorials before testing the Overview tutorial. The Households tutorial could then start by itself 700 ms after the page loaded, and its overlay caught the click on the household link, which by design ends the tutorial instead of navigating. The test now leaves only the Overview tutorial unseen.

## 73. Cold-development regression tests

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. Cold-development results are recorded for Phase 5 (5/5) and Phase 5.1 (master report).

## 74. Firmware tests

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. Firmware parity results are recorded for Phase 5 and Phase 5.1.

## 75. Python and ML tests

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. Python results are recorded for Phase 5 (6/6) and Phase 5.1.

## 76. Accessibility results

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The axe checks run inside the browser suite, which passed at `f3e7a37`. No separate accessibility figure was kept.

## 77. Production build results

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The earliest recorded run of the Phase 4.5 final code is the Phase 5 baseline at `f3e7a37` (the Phase 4.5 code with only previously uncommitted Phase 4.5 files added; Phase 5 report §4): the production build succeeded.

## 78. Dependency audit

**Not recorded in Phase 4.5.** No log of this run was kept with the Phase 4.5 work, so no figure is given here. The Phase 5 report records `npm audit` on the Phase 5 code.

## 79. Remaining architectural risks

1. **One server.** Physical databases share one PostgreSQL server, its superuser and its files. A server compromise, disk loss or superuser leak exposes or loses every household. Off-machine backups and a second server are outside this phase.
2. **The web process holds the master key** and can decrypt every household's runtime credential (§18). Possible mitigations are a credential broker, per-request short-lived roles, or OS key storage.
3. **The provisioner's CREATEROLE** is powerful, even though it is not a superuser. Keep it on the server only, and never in the web environment.
4. **Connection scaling.** With 100 `max_connections`, about 64 household connections across the web server and the worker is the practical ceiling. Many simultaneously active households would need PgBouncer, which is free but not configured here.
5. **Platform figures can lag** the households by up to one sync interval. They are labelled as fresh or stale, never shown as live.
6. **Migrations are run N times:** a failed household stays on `upgrade_required` and is refused, which is safe but makes it unavailable.
7. **No browser test in database mode** (§72). *Closed in Phase 5.1: `npm run test:e2e:tenancy`.*
8. **Not adopted on `jk_dev`** (§83, §88).

## 80. Local development setup

Shared mode is unchanged: README "Run it locally" plus the Phase 4 roles. Database mode: [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md). Exact commands are in §91.

## 81. Shared-mode compatibility

`TENANCY_MODE` defaults to `shared`. In shared mode:
- every Phase 0–4 path is unchanged;
- the platform functions read the shared tables (`not tenancy_is_database()`);
- `jk_service` keeps its Phase 4 grants.

The whole existing test suite and the browser suite run in shared mode and pass (§71–§72).

## 82. Separate-database mode setup

See [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md) §2–§5 and §91 below.

## 83. Existing development database adoption

The procedure is in [PHASE4_5_DEV_DATABASE_UPGRADE.md](../setup/PHASE4_5_DEV_DATABASE_UPGRADE.md):
- **Stage 0:** backup.
- **Stage 1:** forward migrations 0006–0015.
- **Stage 2:** roles and ownership.
- **Stage 3:** CONNECT.
- **Stage 4:** legacy migration and cutover.
- **Rollback.**

**Status: not performed.** It needs the owner's explicit approval, because it changes real development data and privileges.

## 84. Recovery and troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| 503 `TENANCY_MODE_MISMATCH` | `.env.local` `TENANCY_MODE` ≠ `tenancy_settings.mode` | correct the environment; never change the mode without the cutover procedure |
| 503 `TENANT_NOT_READY` | provisioning pending or failed | `tenancy status`, then `tenancy provision <id>` or `tenancy retry-job <job>` |
| 503 `TENANT_UPGRADE_REQUIRED` | household schema behind | `tenancy migrate <id>` / `--all` |
| `TENANT_SECRET_INVALID` | key missing from `TENANT_SECRET_KEYS`, or ciphertext damaged | restore the key; otherwise `tenancy rotate <id>` |
| `TENANT_POOL_SATURATED` | too many concurrent household transactions | wait; or raise limits within §6 of the setup guide |
| `RESTORE_SESSIONS_ACTIVE` | sessions still open on the database being replaced | stop the web server and worker for that window, then retry |
| sync shows "stale" | worker not running, or the household failing | start the worker; check failures on the System health page |

## 85. Cost and infrastructure requirements

**Free:** the installed PostgreSQL 16, Node and Windows Task Scheduler. No new service, no paid tier, no Redis, Kafka or Kubernetes.

Each empty household database takes about 9.15 MB of disk (§63).

## 86. Supabase compatibility limitations

Supabase gives one database per project, so database-per-household **is not available** on one Supabase project. On Supabase:
- the application keeps working in **shared** mode (RLS isolation, as in Phase 4);
- database mode needs a self-managed PostgreSQL server, or one project per household (paid beyond the free tier).

Phase 4.5 introduced no Supabase-specific code, and **nothing was verified on Supabase**.

## 87. Git branch and commit history

Phase 4.5 commits on `feature/phase-4-5-physical-household-tenancy` (from `git log`, filled in Phase 5.1):

| Commit | Message |
|---|---|
| `d7b80bc` | Phase 4.5: control plane, household database baseline, provisioner and isolation proof of concept |
| `215e4cb` | Phase 4.5: household features, device paths and maintenance on household databases |
| `443272d` | Phase 4.5: fail-closed mode check, credential rotation and key re-wrap, pool bounds tests |
| `c1cc2a2` | Phase 4.5: platform intelligence from synchronised projections in database mode |
| `580afe5` | Phase 4.5: operator CLI, per-household backup/restore and legacy migration utility |
| `9185f12` | Phase 4.5: system administrator infrastructure section, copyable commands, two-column mobile metrics |
| `7a94b4d` | Phase 4.5: non-superuser ownership (jk_owner) and mode-specific jk_service privileges |
| `9aa1240` | Phase 4.5 docs: tenancy architecture, databases, security, setup and jk_dev adoption runbook |
| `e39ad9d` | Phase 4.5: household-database tutorial step, tour focus return, browser verification of all eight platform tutorials |
| `0bff047` | Phase 4.5: fix household schema version read as the provisioner; multi-database migration tests |

`f3e7a37`, made at the start of Phase 5, committed the remaining Phase 4.5 files unchanged: benchmark and screenshot scripts, a harness reload, this draft report and the benchmark JSON.

## 88. Confirmation of development database preservation

`jk_dev` was **only read**: inventory queries, and the CLI's protected-database refusal. The tests and benchmarks used only `jk_test`, `jk45_control_test`, `jk45_legacy_test`, `jk_upgrade`, `jk_e2e` and `jk_tt_` / `jk_tr_` databases. After the final runs:

Not recorded at the end of Phase 4.5. Checked read-only in Phase 5 and again in Phase 5.1: `jk_dev` is still at the Phase 1 migration (`20261129000005`), with 2 households and 5 profiles. It was never adopted to Phase 4.5.

## 89. Recommended Phase 5 scope

Phase 5 was **not started**. Recommended scope:
1. the approved `jk_dev` adoption, following the runbook;
2. browser e2e in database mode;
3. a credential broker, or short-lived per-request roles;
4. PgBouncer for connection scaling;
5. off-machine encrypted backups;
6. a second server, or managed PostgreSQL, for one-server-failure resilience;
7. the Phase 5 safety-interface, hardware and field work planned in the roadmap: live ESP32, calibration, push and email.

---

## 90. Task-by-task status

Not recorded in Phase 4.5: the draft report never got its task table. The status of every Phase 4.5 requirement as of Phase 5.1 is in `docs/reports/MASTER_SOFTWARE_REQUIREMENTS_TRACEABILITY.md`, section "Phase 4.5".

## 91. Exact PowerShell commands

Not recorded in Phase 4.5. The commands are in [PHASE4_5_TENANCY_SETUP.md](../setup/PHASE4_5_TENANCY_SETUP.md) and, for the final software, in [FINAL_DAILY_STARTUP_GUIDE.md](../setup/FINAL_DAILY_STARTUP_GUIDE.md).
