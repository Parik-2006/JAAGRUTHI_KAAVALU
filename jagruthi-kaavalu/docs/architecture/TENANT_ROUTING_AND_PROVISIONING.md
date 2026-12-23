# Phase 4.5 architecture: database-per-household tenancy

**Scope:** each household's private data in its own PostgreSQL database on the **same PostgreSQL server** as the control plane. These are separate databases, not separate servers. Mode `shared` (Phase 4) remains the default and is unchanged.

Code:
- `src/lib/server/tenancy/*`
- control plane: `supabase/migrations/…0014_phase4_5_control_plane.sql` and `…0015_phase4_5_platform_projections.sql`
- household schema: `supabase/tenant/0001_tenant_baseline.sql`

## 1. Components

```mermaid
flowchart LR
  subgraph Browser
    UI[Household app / Platform console]
  end
  subgraph Web["Next.js web process (jk_app: authenticated + jk_service)"]
    R[Tenant router<br/>membership re-checked per transaction]
    P[Bounded pool manager<br/>LRU, idle close, global limit, back-off]
  end
  subgraph Worker["Worker process (jk_worker + jk_provisioner)"]
    J[Durable jobs<br/>provision, device attach/release]
    M[Rollups, retention, platform sync]
  end
  subgraph PG["One PostgreSQL 16 server"]
    CP[(Control plane<br/>identities, memberships, device registry,<br/>registry, jobs, encrypted credentials,<br/>platform projections)]
    T1[(jk_t_… household A)]
    T2[(jk_t_… household B)]
  end
  ESP[ESP32 device] -->|telemetry, HMAC| Web
  UI --> Web
  R --> CP
  R --> P --> T1 & T2
  J --> CP
  J -->|CREATE DATABASE as provisioner| T1 & T2
  M -->|per-household maintenance login| T1 & T2
  M -->|aggregates only| CP
```

## 2. Table ownership matrix

| Data | Control plane | Household database | Notes |
|---|---|---|---|
| Users, profiles, sessions, local auth | ✔ | — | identity is global |
| Households, memberships, invitations, research consent | ✔ authoritative | `households` (id only) | consent is checked in the control plane |
| Device registry, credentials, pairing tokens, `assignment_generation` | ✔ authoritative | `devices` history row with the generation | telemetry is accepted only when the generations match |
| Raw readings, quarantine, alerts, acknowledgements, commands, notification logs, practice sessions, household audit, hourly summaries | shared mode only | ✔ (database mode) | `jk_service` loses access to the shared copies in database mode (P4.5-19) |
| Lab / unpaired devices and lab simulation | ✔ | — | in database mode, readings from an unpaired device are **discarded** (shared mode stored them with no household) |
| Tenancy registry, jobs, maintenance state, encrypted credentials | ✔ | `jk_tenant.identity` | — |
| Platform figures | `platform_tenant_*` projections | produced by `jk_tenant.platform_snapshot()` | aggregates and counters only, never readings |

## 3. Provisioning state machine

```mermaid
stateDiagram-v2
  [*] --> pending: create_household() (same transaction)
  pending --> provisioning: worker claims job (SKIP LOCKED, lease)
  provisioning --> applying_schema
  applying_schema --> validating
  validating --> ready: identity, grants, CONNECT, logins verified
  provisioning --> retry_scheduled: error (backoff)
  applying_schema --> retry_scheduled
  validating --> retry_scheduled
  retry_scheduled --> provisioning: next attempt (idempotent resume)
  retry_scheduled --> failed: attempts exhausted
  failed --> provisioning: operator retry-job
  ready --> upgrade_required: newer household schema
  upgrade_required --> ready: tenancy migrate
  ready --> archived: household archived (database kept)
```

Each step is idempotent:
- roles are created if missing, and their attributes are verified;
- the database is created only if absent, and refused if owned by another role;
- the identity binding is checked;
- schema migrations are recorded with checksums.

Concurrent attempts are serialised with an advisory lock.

## 4. Request routing

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web (router)
  participant C as Control plane
  participant T as Household DB
  B->>W: request (session cookie only)
  W->>W: mode check (TENANCY_MODE = tenancy_settings.mode, else 503)
  W->>C: membership of session user (never a client-supplied household id)
  C-->>W: household id, role, registry row (ready?), credential version
  W->>W: decrypt runtime password (AES-256-GCM, AAD = household+purpose+version)
  W->>T: pool(database, credential version) → BEGIN; SET LOCAL ROLE jk_tenant_user; claims {sub,hid,hrole}
  W->>T: verify jk_tenant.identity = expected household (else TENANT_IDENTITY_MISMATCH)
  T-->>W: rows (RLS still enforced inside the household database)
  W-->>B: response
```

There is no fallback: a household whose database is not `ready` gets 503. It never gets the shared tables or another household's database.

## 5. Telemetry with assignment generations

```mermaid
sequenceDiagram
  participant D as ESP32
  participant W as Web
  participant C as Control plane
  participant T as Household DB
  D->>W: POST telemetry (device HMAC)
  W->>C: device → household, generation, paired_at
  alt unpaired
    W-->>D: accepted, discarded (database mode)
  else paired
    W->>T: ensure attached (generation) then insert readings
    Note over T: sampled before pairing (−60 s grace) → quarantine before_assignment<br/>generation mismatch → quarantine generation_mismatch
    T-->>W: commit
    W-->>D: ACK only after the household commit
  end
  Note over C,T: unpair → outbox job device_release (releasedAt)<br/>worker: readings sampled after release → quarantine after_release
```

## 6. Cross-database consistency (no distributed ACID)

Writes that touch the control plane and a household database are **not** one transaction. Instead:
- **Outbox:**
  - Device assignment changes write a `device_attach` or `device_release` job in the same control-plane transaction.
  - The worker applies the job to the household database, idempotently and gated by generation.
  - The web path also reconciles immediately, best effort.
- **Membership:**
  - Membership lives only in the control plane and is re-checked for every household transaction.
  - Removal therefore takes effect on the next request; nothing is cached.
- **Platform projections:**
  - The worker reads one consistent snapshot per household and replaces it by key.
  - The version is the snapshot's clock microseconds; an older version is ignored, so nothing is counted twice.
  - Freshness is reported per household as fresh, stale (older than 2 h) or missing.
- **Research consent:**
  - Consent is checked in the control plane before extraction, and again after it. A household that withdrew meanwhile is dropped.
  - Device ids are replaced by salted hashes, salted per export.

## 7. Credentials and keys

- There are two logins per household: runtime and maintenance. Each has a 32-byte random password. Its SCRAM-SHA-256 verifier is computed by the provisioner, so `CREATE/ALTER ROLE` never sends the plaintext password to the server or its logs.
- Passwords are stored only encrypted, with AES-256-GCM, a random IV, and AAD bound to the household, purpose and version.
- Keys come from `TENANT_SECRET_KEYS` (`id:base64,…`), which is outside the database and the repository.
- Rotation (`tenancy rotate`):
  - sets new passwords and retires the old credential rows;
  - pools keyed by `(database, version)` drain the old version.
- Re-wrap (`tenancy rewrap`) re-encrypts with the active key. An undecryptable row is reported, not fatal.
- No API returns a database name, login, password, ciphertext or connection string. This is tested for `/api/system/tenancy`.

## 8. Pools (per process)

The defaults allow at most 16 pools × 2 connections per process and 20 household transactions in flight. Beyond that, callers wait at most 5 s, then get `TENANT_POOL_SATURATED`. Other behaviour:
- Idle pools close after 60 s.
- When the cache is full, the least recently used idle pool is evicted. A pool with work in flight is never evicted.
- An unreachable household backs off: 2 s, doubling up to 60 s. It fails fast, and other households are unaffected.

The web process, the worker and each CLI run each have their own limits.

## 9. Least privilege (P4.5-18/19/20)

- **`jk_owner`:**
  - It owns every object in the control plane's application schemas: NOLOGIN, not a superuser, no CREATEDB, CREATEROLE or BYPASSRLS. SECURITY DEFINER functions therefore run without superuser rights.
  - Adoption is opt-in (`tenancy adopt-ownership`) and is not part of `db:migrate`.
- **Household databases:** owned by `<db>_o`, NOLOGIN. After a backup restore, nothing in the database is owned by a superuser; this is tested.
- **`jk_service`:** has no access to the control plane's shared household-data tables in database mode.
- **CONNECT:**
  - Household databases accept connections only from their own two logins and the provisioner.
  - Project test databases accept only their test logins.
  - `jk_dev` is unchanged until the approved adoption procedure.
