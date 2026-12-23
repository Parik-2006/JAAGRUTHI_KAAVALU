# System administrator architecture (Phase 4)

Permissions: [`SYSTEM_ADMIN_PERMISSION_MATRIX.md`](../security/SYSTEM_ADMIN_PERMISSION_MATRIX.md).
Database roles: [`LEAST_PRIVILEGE_DATABASE_ROLES.md`](../security/LEAST_PRIVILEGE_DATABASE_ROLES.md).

```mermaid
flowchart LR
  UI["/system/* pages (server components)<br/>/platform-report (A4)"] --> SVC["src/lib/server/platform.ts<br/>assertSystemAdmin"]
  API["/api/system/* (CSV, research export,<br/>device actions)"] --> SVC
  SVC -->|asUser: role authenticated| FN["platform_* SECURITY DEFINER<br/>assert_system_admin, bounded, aggregates"]
  SVC -->|RLS: system admin policies| DEV[(devices, device_status,<br/>alerts, notification_logs, audit_logs)]
  FN --> DB[(households, members, hourly summaries,<br/>subscriptions, research_exports)]
  SVC --> DOM["domain/platform.ts<br/>fleetCoverage, platformInsights (pure)"]
```

## Sections

| Route | Content |
|---|---|
| `/system` | metrics with definitions, operational observations, device status, recent platform events |
| `/system/households`, `/[ref]` | anonymous household registry with filters, paging, lifecycle and device state; no lifecycle actions |
| `/system/devices`, `/[id]` | provisioning, fleet filters, live vs last-reported state, credential state, 24 h quality, guarded actions |
| `/system/analytics` | fleet connectivity, incidents, firmware |
| `/system/notifications` | push configuration, provider outcomes, reasons, subscription health |
| `/system/research` | consent, provenance, quality, export with purpose, export history |
| `/system/activity` | platform events only (no household or `auth.*` rows) |
| `/system/reports`, `/platform-report` | A4 report and six aggregate CSV datasets |
| `/system/health` | database role and latency, migrations, rollups, maintenance runs, storage, retention |
| Engineering tools | unchanged Phase 0 pages (telemetry, analysis, events, lab, simulation, AIML) |

## Metric definitions

| Metric | Definition |
|---|---|
| Households | non-demonstration households (any lifecycle state) |
| Active household | not archived **and** at least one member. Not based on sign-in activity. |
| Archived | `archived_at` set (last member left) |
| Physical / virtual devices | non-revoked devices by kind; physical excludes demonstration households |
| Paired / unpaired | physical, `active` with a household / `unpaired` |
| Connected now | paired physical with last contact within G (the Home staleness rule) |
| Disconnected | paired physical that reported before, not within G |
| Never reported | physical, not revoked, no contact |
| Monitoring now | connected and both gas sensors valid in the last report |
| Gas sensor fault reported | paired physical whose last report marked MQ-6 or MQ-2 invalid |
| Real incidents active now | `alert_events.status = 'active'`, provenance real, outside demonstration households (one row = one incident) |
| Fleet monitoring coverage | Σ monitored / Σ measured device time over whole IST hours after pairing, from summaries; pending hours excluded |
| Repeated interruptions | devices with ≥ 3 interruptions (≥ 1 s) in the period |
| Push accepted / failed / not attempted | `notification_logs` push rows `sent` / `failed` / `skipped`; accepted ≠ delivered |
| Firmware | `devices.firmware_version` as last reported; NULL = unknown; no obsolescence labels |
| Research-eligible | consenting, not archived, not demonstration; from complete processed hours |

Data classifications are kept apart everywhere: physical (`REAL`), device test
(`REAL_DURING_SOFTWARE_SIM`, alerts with `software_simulation`), practice (virtual devices), lab
(physical readings without a household), and synthetic demonstration (`households.is_demonstration`).

## Privacy rules

* Households appear as `H-` + 8 hex characters of SHA-256(id): stable, not reversible in practice, no
  names. Collisions are possible in principle; the detail page refuses ambiguous references.
* No names, emails, member identities, invitation addresses, login history, subscription endpoints or
  keys, device secrets or pairing codes in any platform output (tested in the browser and in SQL).
* Incident figures are aggregates; per-household counts appear only on the H-ref detail page as 30-day
  totals. Platform acknowledgement timing is **suppressed below 5 incidents or 3 households**.
* No risk rankings, scores or forecasts.

## Operational insight rules (deterministic, `domain/platform.ts`)

| Rule | Evidence | Severity |
|---|---|---|
| `db_privileged` | runtime login is superuser or BYPASSRLS | warning |
| `stale_devices` / `stale_device` | ≥ 2 / 1 disconnected | warning / info |
| `sensor_faults` | paired devices with invalid gas sensors | warning |
| `repeated_interruptions` | devices with ≥ 3 interruptions in the period | warning |
| `rollup_stale` | completed dirty hours and no successful run for > 2 h (or never) | warning |
| `rollup_backlog` | completed dirty hours older than 3 h | info |
| `retention_pressure` | oldest pending hour older than retention − 7 days | warning |
| `backfill_incomplete` | backfill horizon not reached | info |
| `push_failures` | push configured, ≥ 10 attempts in 7 days, > 20 % failed | warning |
| `push_unconfigured` | no VAPID keys | info |
| `never_reported`, `unpaired`, `firmware_unknown` | counts > 0 | info |
| `coverage_evidence` | ≥ 25 % of device time pending | info |
| `research_quality` | eligible readings with < 90 % valid gas | info |

Each insight has a title, supporting fact, metric, time window, severity, next step and destination.
None can act on hardware.

## Notification health

Reads `notification_logs` and subscription counts only; never sends anything. Reason categories:
provider error, not configured, no subscription, disabled by the user, practice (owner only), other.
"Revoked after failures" = revoked with `failure_count > 0` (404/410 or five failures); the database
does not record the exact reason, so this category also includes expired subscriptions.

## Device provisioning

Secrets: 256-bit random, stored as SHA-256 (a bearer secret, so a one-way hash is correct), shown once
in a `private, no-store` response and kept only in component memory. Pairing codes: 40-bit random,
single use, 24 h (or 10 min when requested by the device), SHA-256 stored, row-locked pairing, 5 failures
per 15 minutes. New in Phase 4: re-issue a pairing code for an unpaired device; decommission an unpaired
device; rotating a **paired** device's secret requires an explicit confirmation (HTTP 409 otherwise),
because it stops that household's monitoring until the unit is re-flashed. All audited.
