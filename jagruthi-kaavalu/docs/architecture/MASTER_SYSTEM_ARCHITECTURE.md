# Master system architecture (final software, Phase 5.1)

This document describes the system **as implemented** at the end of Phase 5.1. Every box in the diagrams is a real module, table, route or command in the repository. It consolidates the earlier phase documents (`PROJECT_ARCHITECTURE.md`, `TENANT_ROUTING_AND_PROVISIONING.md`, `HOUSEHOLD_SAFETY_ARCHITECTURE.md`, `NOTIFICATION_LIFECYCLE.md`, `HOURLY_ROLLUP_IMPLEMENTATION.md`, `SYSTEM_ADMIN_ARCHITECTURE.md`); those remain as the detailed references.

Jaagruthi Kaavalu is an academic prototype, **not certified LPG safety equipment**. Nothing in the software proves that gas is absent or that a valve closed.

## 1. Complete system

```mermaid
flowchart LR
  subgraph Phone["Browser / installed PWA"]
    UI["Next.js pages (React 19)"]
    SW["Service worker public/sw.js<br/>offline guide en/kn/hi, push"]
  end
  subgraph Server["Next.js server (Node)"]
    Pages["src/app/** pages and layouts"]
    API["src/app/api/** route handlers"]
    Svc["src/lib/server/services/*<br/>queries.ts, analytics/, platform.ts"]
    Router["tenancy/router.ts<br/>(database mode)"]
  end
  subgraph PG["PostgreSQL 16 (one server)"]
    CP[("control plane / shared database<br/>jk_dev in shared mode")]
    HDB[("household databases<br/>one per household (database mode)")]
  end
  ESP["ESP32 device or virtual device"]
  Workers["CLI workers<br/>analytics:rollup, tenancy worker,<br/>notifications:retry"]
  Push["Browser push services<br/>(optional, VAPID)"]
  UI --> Pages
  UI --> API
  SW --> UI
  ESP -->|"Bearer device credential"| API
  Pages --> Svc
  API --> Svc
  Svc --> CP
  Svc --> Router --> HDB
  Workers --> CP
  Workers --> HDB
  Svc -->|"Web Push (optional)"| Push --> SW
```

Mode is chosen by `TENANCY_MODE` (`shared` default, or `database`) and must equal `tenancy_settings.mode` in the control plane; a mismatch answers 503 `TENANCY_MODE_MISMATCH`.

## 2. Three application roles

```mermaid
flowchart TB
  U["Signed-in user"] --> M{"household_members.role"}
  M -->|member| Member["Member: /app Home, Alerts, History,<br/>Safety & Help, Practice, Profile"]
  M -->|admin| Admin["Household administrator: member pages +<br/>/app/manage Overview, Family, Device,<br/>Analytics, Activity, Reports"]
  U --> S{"profiles.system_role"}
  S -->|system_admin| Sys["System administrator: /system<br/>aggregate platform data only,<br/>no household names or emails"]
```

Each role is enforced four times: page guard, route handler guard (`route-guards.test.ts` checks every API route), service check and SQL (RLS policies and SECURITY DEFINER functions).

## 3. Authentication

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as /api/auth/login
  participant L as auth.ts localSignIn
  participant D as local_auth.credentials / sessions
  B->>A: email, password (same-origin check)
  A->>L: rate limits: per email, per source,<br/>or per known device (jk_known_device cookie)
  L->>D: verify scrypt hash
  L->>D: insert session (hashed id)
  L-->>B: jk_session (httpOnly, signed) + jk_known_device (path /api/auth)
  B->>A: later requests carry jk_session
  Note over D: logout, password change and member removal<br/>revoke sessions server-side
```

Verification and reset tokens are stored hashed (`local_auth.email_tokens`); local mail goes to `local_auth.mail_outbox` (`/dev/mailbox`, development only). Supabase mode remains supported in code but was not verified.

## 4. Household registration

```mermaid
sequenceDiagram
  participant U as New user
  participant W as /api/auth/register, /verify
  participant O as /onboarding
  participant F as create_household() (SQL)
  participant Q as tenant_jobs
  U->>W: register, open verification link
  U->>O: household name
  O->>F: create household, admin membership
  alt database mode
    F->>Q: tenant_databases status 'pending' + provision job (same transaction)
    O-->>U: "Your household is being set up" (auto-refresh)
  else shared mode
    O-->>U: choose device (virtual or physical pairing)
  end
```

## 5. Control-plane database

```mermaid
erDiagram
  profiles ||--o| household_members : "one household per account"
  households ||--|{ household_members : "max 3 seats, 1 admin"
  households ||--o{ household_invitations : "pending reserves a seat"
  households ||--o| tenant_databases : "database mode"
  tenant_databases ||--o{ tenant_credentials : "AES-256-GCM encrypted"
  tenant_databases ||--o{ tenant_jobs : "provision, migrate, device jobs"
  devices }o--|| households : "assignment_generation"
  households ||--o{ platform_tenant_hours : "synced projections"
```

In database mode the control plane holds identity, membership, the device registry, the tenant registry and platform projections; household data (readings, alerts, commands, responses, notifications) lives only in the household database.

## 6. Separate household databases

```mermaid
flowchart LR
  subgraph H1["jk_t_<16 hex> (jk_tt_ in tests), household A"]
    I1["jk_tenant.identity<br/>household_id, database_name"]
    T1["sensor_readings, sensor_hourly,<br/>alert_events, device_commands,<br/>incident_responses, notification_logs, …"]
  end
  subgraph H2["household B database"]
    I2["jk_tenant.identity"]
    T2["same schema, own data"]
  end
  R1["jk_t_<A> runtime login"] -->|CONNECT only here| H1
  R2["jk_t_<B> runtime login"] -->|CONNECT only here| H2
  O1["jk_t_<A>_o (NOLOGIN owner)"] -.owns.-> H1
```

Database names are `jk_t_` + 16 hex characters of SHA-256 of the household id (`tenancy/naming.ts`); tests use `jk_tt_`. Schema: `supabase/tenant/0001_tenant_baseline.sql`, `0002_phase5_incident_responses.sql` (version 2, `TENANT_SCHEMA_VERSION`). `PUBLIC` has no CONNECT on household databases.

## 7. Tenant provisioning

```mermaid
sequenceDiagram
  participant W as tenancy worker (jk_provisioner: CREATEDB, CREATEROLE, not superuser)
  participant C as control plane
  participant P as PostgreSQL
  W->>C: lease provision job (SKIP LOCKED, lease timeout)
  W->>P: CREATE ROLE owner/runtime/maintenance; CREATE DATABASE
  W->>P: apply supabase/tenant/*.sql as owner
  W->>P: bind jk_tenant.identity
  W->>C: store encrypted credentials, status 'ready', schema version
  Note over W,C: idempotent; interrupted runs resume; failures -> 'failed' with a code
```

## 8. Tenant routing

```mermaid
flowchart TB
  Req["request (user id, household id)"] --> Mem{"member of household?<br/>(control plane)"}
  Mem -->|no| F403["403 FORBIDDEN"]
  Mem -->|yes| St{"tenant_databases.status"}
  St -->|pending/failed| N["503 TENANT_NOT_READY"]
  St -->|upgrade_required or version ≠ 2| U["503 TENANT_UPGRADE_REQUIRED"]
  St -->|ready| Pool["bounded pool (2 per household,<br/>16 pools, 20 total)"]
  Pool -->|connection failure / back-off| X["503 TENANT_UNAVAILABLE"]
  Pool --> Tx["BEGIN; SET LOCAL ROLE jk_tenant_user;<br/>claims {sub, hid, hrole};<br/>check identity = route"]
  Tx -->|mismatch| IM["503 TENANT_IDENTITY_MISMATCH"]
  Tx --> Q["query with RLS"]
```

There is no fallback to the shared tables. Pages show `HouseholdDataState` for the three 503 states (Phase 5.1): no all-clear, leave-first guidance and the 1906 link stay visible.

## 9. Database roles

```mermaid
flowchart LR
  postgres["postgres (superuser)<br/>migrations, one-time setup"]
  owner["jk_owner (NOLOGIN)<br/>owns control-plane objects;<br/>SECURITY DEFINER runs as it"]
  app["jk_app (login)<br/>web application"] --> auth["authenticated (RLS)"]
  app --> svc["jk_service"]
  worker["jk_worker (login)"] --> maint["jk_maintenance"]
  prov["jk_provisioner (login)<br/>CREATEDB CREATEROLE"] --> provg["jk_provisioning"]
  trt["jk_t_<h> runtime"] --> tu["jk_tenant_user / jk_tenant_service"]
  tm["jk_t_<h>_m"] --> tmg["jk_tenant_maint"]
```

Adoption of these roles on `jk_dev` is an owner action (`docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md`).

## 10. Device API

```mermaid
sequenceDiagram
  participant S as System admin
  participant H as Household admin
  participant D as Device (ESP32 / virtual)
  participant API as /api
  S->>API: POST /api/system/devices {name} -> serial, secret (once), pairing code
  H->>API: POST /api/household/devices/pair {code}
  D->>API: POST /api/device/telemetry (Bearer id.secret)
  D->>API: POST /api/device/events
  D->>API: GET /api/device/commands
  D->>API: POST /api/device/commands/ack {command_id, nonce, result}
```

## 11. Telemetry ingestion

```mermaid
flowchart LR
  T["POST /api/device/telemetry"] --> Auth["authenticateDevice<br/>(hashed secret)"]
  Auth --> G{"device assigned?<br/>generation matches?"}
  G -->|no / released| Q["telemetry_quarantine<br/>(database mode)"]
  G -->|yes| Ins["insert sensor_readings<br/>(dedupe by boot_id + sequence)"]
  Ins --> Dirty["sensor_hourly_dirty (trigger)"]
  Ins --> W{"local_warning?"}
  W -->|yes| Al["open POSSIBLE_LEAK alert"] --> N["notifyAlert"]
  Ins --> DS["device_status, last_seen_at"]
```

## 12. Status evaluation

```mermaid
flowchart TB
  Poll["StatusProvider polls /api/household/status every 4 s"] --> Eng["household-status.ts (pure)"]
  Eng --> P1{"genuine active leak?"} -->|yes| E["Possible leak (emergency)"]
  P1 -->|no| P2{"practice incident?"} -->|yes| Pr["Practice"]
  P2 -->|no| P3{"phone offline / server or household data unavailable / session?"} -->|yes| C["Connection state (no all-clear)"]
  P3 -->|no| P4{"device fresh and both gas sensors valid?"} -->|yes| OK["Monitoring active"]
  P4 -->|no| Deg["Not monitoring: reason shown"]
```

## 13. Alerts

```mermaid
stateDiagram-v2
  [*] --> active: device warning / sensor fault / offline sweep
  active --> active: acknowledged by members (seen)
  active --> resolved: device reports the condition cleared / practice session ends
  resolved --> [*]
```

## 14. Command lifecycle

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: member presses shut-off (online only)
  REQUESTED --> AUTHORIZED
  AUTHORIZED --> QUEUED
  QUEUED --> DELIVERED: device poll
  QUEUED --> EXPIRED: expires_at passed
  DELIVERED --> EXECUTED: ack "executed" with the nonce (then ACKNOWLEDGED in the same step)
  DELIVERED --> FAILED: ack failed
  DELIVERED --> UNCONFIRMED: no ack before expiry
  EXECUTED --> ACKNOWLEDGED
  ACKNOWLEDGED --> [*]
```

The UI says "the device reported that it carried out the request" and never "verified"; a device report does not prove the gas is off. Offline presses are not queued.

## 15. Notifications

```mermaid
flowchart LR
  A["new alert"] --> IA["in-app (always)"]
  A --> Pref{"member preferences,<br/>practice? critical?"}
  Pref -->|skip| Log1["notification_logs skipped + reason"]
  Pref -->|send| VK{"VAPID configured?"}
  VK -->|no| Log2["skipped: push not configured"]
  VK -->|yes| Allow{"endpoint host allow-listed?"}
  Allow -->|no| Log3["skipped"]
  Allow -->|yes| Send["web-push"]
  Send -->|accepted| S1["sent"]
  Send -->|5xx/429| R["queued, retry ≤3 attempts<br/>notifications:retry"]
  Send -->|404/410| Rev["subscription revoked"]
```

Retries re-check membership, preferences and whether the incident is still active. In database mode each household database is processed separately; one unavailable household does not block others (Phase 5.1 test).

## 16. Family coordination

```mermaid
sequenceDiagram
  participant M as Member
  participant API as /api/alerts/[id]/respond
  participant DB as incident_responses (household database)
  M->>API: "acknowledged" / "outside" / "needs assistance" (self-reported)
  API->>DB: record_incident_response (one current response per person)
  DB-->>M: timeline: started, acknowledged, response
  Note over DB: administrators see counts on Overview;<br/>platform sees totals only, small counts hidden
```

## 17. Hourly aggregation

```mermaid
flowchart LR
  R["sensor_readings"] -->|trigger| D["sensor_hourly_dirty"]
  D --> Wk["analytics:rollup / tenancy rollup<br/>(jk_maintenance, SKIP LOCKED)"]
  Wk --> H["sensor_hourly (exact sums, counts)"]
  Q["analytics query"] --> Hy{"complete hour summarised?"}
  Hy -->|yes| H
  Hy -->|no| R
```

## 18. Platform synchronisation (database mode)

```mermaid
flowchart LR
  HDB[("household databases")] -->|"tenancy worker: versioned snapshots"| P["platform_tenant_hours, _incidents,<br/>_notifications, _ack_delays, _snapshots"]
  P --> Sys["/system pages (aggregates, fresh/stale label)"]
```

Replays never double-count (snapshots replace by key and version).

## 19. Research consent

```mermaid
flowchart LR
  Adm["household admin"] -->|set_research_consent| HH["households.research_consent"]
  Sys["system admin research export"] --> Chk{"consent now?"}
  Chk -->|no| Ex["excluded"]
  Chk -->|yes| Ps["pseudonymised rows<br/>research_exports audit row"]
```

## 20. Maintenance

```mermaid
flowchart TB
  W["npm run tenancy -- worker (database mode)<br/>npm run analytics:rollup -- --watch (shared)"] --> J["provision / migrate jobs"]
  W --> DJ["device outbox jobs (attach, release)"]
  W --> RU["rollups"]
  W --> SY["platform sync"]
  W --> RT["retention (dry run first)"]
  Off["offline sweep: /api/cron/offline-check (CRON_SECRET)"] --> DO["DEVICE_OFFLINE alerts"]
```

Emergency detection, alerts and commands never depend on these processes.

## 21. PWA offline behaviour

```mermaid
flowchart LR
  Nav["navigation"] --> Net{"network?"}
  Net -->|yes| Page["live page"]
  Net -->|no| Off["/offline (precached, en/kn/hi):<br/>leave first, safety steps, 1906/112/101/108"]
  API["/api/*"] -->|never cached| NetOnly["network only"]
  Shut["shut-off while offline"] --> NS["'not sent', nothing queued"]
```

## 22. Backup and recovery

```mermaid
flowchart LR
  B["tenancy backup <id>"] -->|"pg_dump as household owner"| Ar["archive + manifest<br/>(checksum, counts, version)"]
  Ar --> V["restore --file: scratch jk_tr_…, verify, drop"]
  Ar --> Rp["restore --replace <db>: same grants and owner"]
  CPB["pg_dump control plane"] --> CPA["membership, registry, encrypted credentials"]
  Key["TENANT_SECRET_KEYS (kept separately)"] -.needed to use.-> CPA
```

A household restore never changes membership (control plane), and commands that expired meanwhile are never delivered (`FINAL_BACKUP_AND_RECOVERY_GUIDE.md`).

## Security headers (Phase 5.1)

Every response carries `Content-Security-Policy` (same-origin only; `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`; inline scripts allowed for Next.js bootstrap; no `unsafe-eval` in production), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` and `Permissions-Policy`. Invitation and auth-token pages add `no-referrer` and `no-store`.
