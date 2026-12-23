# Jaagruthi Kaavalu: Phase 4 implementation report

**System administrator dashboard, least-privilege database roles, hourly telemetry aggregation,
platform intelligence and research privacy**

Branch `feature/phase-4-system-admin-platform-intelligence` (from `cf83a17`). Academic prototype, not
certified gas-safety equipment. Nothing was pushed, merged or deployed. Phase 5 was not started.

## 1. Executive summary

* **Least privilege.** Every server transaction now runs as a restricted role: `asUser` → `authenticated`,
  `asService` → the new `jk_service` (no superuser, no BYPASSRLS, explicit per-table grants and
  policies, audit insert-only). New NOINHERIT logins `jk_app` / `jk_worker` are provisioned by
  `npm run db:roles`. The server-module integration suites (services, analytics, Phase 4 roles, rollups,
  platform) connect through the restricted test login `jk_app_test`, and every production and dev e2e
  test runs the Next.js server through `jk_app_e2e`; the other integration suites use a superuser fixture
  connection that switches to role `authenticated`, and unit tests use no database.
* **Household surveillance closed.** System administrators previously could read every household's raw
  telemetry (Phase 0 policy). Migration 0013 limits them to lab devices and currently-consenting
  households.
* **Hourly rollups.** Implemented (schema, marking trigger, worker, resumable backfill, reprocessing,
  validation, rollup-aware retention). Household analytics use summaries for complete, clean, processed
  hours and raw readings for everything else, and return **identical** results (deep equality) to the
  Phase 3 path in tests and on 1.73 M benchmark readings.
* **Performance at the firmware rate (2.5 s, 1,036,800 readings):** 30-day analytics **8,438 ms → 68 ms**
  (median), 7-day **1,630 ms → 50 ms**. Ingestion cost not measurable. Summaries are 0.23 % of raw size.
* **Platform console.** Overview, households (anonymous references), device fleet and details,
  connectivity/incident/firmware analytics, notification health, research, platform activity, reports
  (A4 + CSV), system health; 16 deterministic insight rules; 8 tours; English, Kannada, Hindi.
* **Privacy.** System administrators get aggregates and `H-xxxxxxxx` references only; small-cohort
  suppression; research exports are consent-checked at generation time, pseudonymised per export and
  recorded with a purpose. The existing lab-session export was tightened (default-deny consent).
* **Outstanding:** separate physical databases per household (assessed, Phase 4.5 proposal, **not
  implemented**); adoption of the restricted logins on `jk_dev` (documented, needs the owner); live
  hardware, push, email and Supabase verification.

## 2. Starting repository state

`cf83a17` on `feature/phase-3-household-analytics`, clean working tree. Baseline re-run before changes:
lint 0, typecheck 0, **236/236** tests. `jk_dev`: migrations 0001–0005 only (0006–0009 still pending),
2 households, 4 memberships, 3 devices, 0 raw readings, 1 system administrator; application login =
superuser `postgres`. PostgreSQL 16.16 (Windows), Node 24.20; 15.6 GiB RAM, ≈ 3.5 GiB free.

## 3. Previous-phase baseline

Phase 3.1 reported 236 unit/integration, 57 production e2e, 3/3 screenshots, 5/5 dev e2e, firmware pass,
6/6 Python, 33/33 contrast, 0 audit findings. The unit/integration count was confirmed (236/236).

## 4. System administrator architecture

[`docs/architecture/SYSTEM_ADMIN_ARCHITECTURE.md`](../architecture/SYSTEM_ADMIN_ARCHITECTURE.md). Authority =
`profiles.system_role` read from the database per request; three independent checks (page/route guard,
service `assertSystemAdmin`, SQL `assert_system_admin()`); no impersonation; refused API access audited.

## 5. Platform permission matrix

[`docs/security/SYSTEM_ADMIN_PERMISSION_MATRIX.md`](../security/SYSTEM_ADMIN_PERMISSION_MATRIX.md) (eight
identities × capabilities).

## 6. Previous database privilege architecture

Superuser application login; `asService` ran as the superuser; rate limiter queried the pool outside a
transaction; SECURITY DEFINER functions from 0002 lacked `pg_temp` in `search_path`. Full inventory:
[`LEAST_PRIVILEGE_DATABASE_ROLES.md` §1](../security/LEAST_PRIVILEGE_DATABASE_ROLES.md).

## 7. New restricted role architecture

Migration identity (owner) · `jk_app` → `authenticated` + `jk_service` · `jk_worker` → `jk_maintenance`
· platform analytics through gated aggregate functions · future `jk_provisioner` (documented only).
`SET LOCAL ROLE` per transaction; NOINHERIT logins fail closed outside transactions.

## 8. Remaining elevated operations

1. SECURITY DEFINER functions (owned by the migration owner, superuser locally) — reviewed, pinned
   `search_path`, no PUBLIC/anon execute.
2. `jk_service` has row-wide access to its granted tables (it has no user identity).
3. `jk_app` can assume `jk_service` inside any transaction (PostgreSQL checks the session user);
   mitigated by parameterised SQL only.
4. **Until adopted on `jk_dev`, the pool login there is still the superuser** (transactions already run as
   restricted roles). The Health page and insight `db_privileged` report it.
5. ~~Console raw-telemetry access~~: restricted by migration 0013 (consenting households and lab devices only).
6. Test logins are cluster-wide; they are enabled only during test runs (see the roles document).

## 9. Database role provisioning

`npm run db:migrate` (owner) creates the group roles; `npm run db:roles -- --apply --generate` creates
`jk_app`/`jk_worker` with SCRAM verifiers (passwords never printed; generated ones go to the git-ignored
`.env.db-roles.local`); `--check` prints attributes.

## 10. Hourly aggregation schema

[`HOURLY_AGGREGATION_SCHEMA.md`](../database/HOURLY_AGGREGATION_SCHEMA.md): `sensor_hourly` (per device,
reading household, IST hour; counts, min/max, exact sums, in-hour coverage, gaps, G, version),
`sensor_hourly_dirty` (generation counter), `rollup_state`, `maintenance_runs`; checks (NULL-when-empty
statistics, bounds, IST alignment), FKs, RLS, indexes.

## 11–13. Aggregation engine, backfill, retry and recovery

[`HOURLY_ROLLUP_IMPLEMENTATION.md`](../architecture/HOURLY_ROLLUP_IMPLEMENTATION.md). Statement-level
marking trigger; worker claims with `FOR UPDATE SKIP LOCKED`, recomputes in a new snapshot, upserts,
deletes exactly the claimed generations; one transaction per batch (≤ 5,000 hours, default 200);
interrupted batches roll back and retry; backfill walks back one window at a time from a persisted
horizon, skipping hours already summarised; `--dry-run`, `--validate`, `--reprocess`, `--watch`.

## 14–16. Duplicate, late and out-of-order telemetry

Unique `(device, boot_id, sequence)` drops retransmissions before marking; equal values with a new
sequence remain separate readings; late readings mark completed hours `late` and are read raw until
recomputed; links between hours are computed at query time, so a reading in hour H+1 never forces
recomputation of hour H; ordering by `(sampled_at, id)` as in the raw query. Limitation: deduplication
relies on the firmware's boot id and sequence.

## 17–20. Raw versus aggregate consistency, formulas, coverage, time zones

[`AGGREGATION_METRIC_EQUIVALENCE.md`](../database/AGGREGATION_METRIC_EQUIVALENCE.md). Peaks preserved
(min/max of extremes), averages from sums and counts, independent validity counts per sensor; coverage
decomposed into in-hour pairs + query-time links + clipped raw edges; IST-aligned hour and day buckets;
exact custom boundaries; current/partial hours raw; missing summaries never treated as zero.
**One Phase 3 computation changed:** temperature/humidity sums are now exact on both paths (integer
centi-units) because float accumulation could round exact ties (e.g. 27.95 °C) differently; definitions
unchanged.

## 21. Database indexes

`sensor_hourly` PK `(device_id, household_id, hour_start)`, `(household_id, hour_start)`, `(hour_start)`;
`sensor_hourly_dirty` PK + `(hour_start)`; `maintenance_runs (task, started_at desc)`. No change to raw
table indexes (the hybrid path uses `sensor_readings_device_time`).

## 22. Database migrations

| Migration | Content |
|---|---|
| `20261202000010_phase4_least_privilege_roles.sql` | group roles, jk_service grants/policies, definer `search_path` hardening, execute hygiene |
| `20261202000011_phase4_hourly_rollups.sql` | rollup tables, trigger, summary function, worker, backfill, reprocess, retention, RLS, jk_maintenance grants; redefines `purge_old_readings` (guarded) |
| `20261202000012_phase4_platform_intelligence.sql` | `household_ref`, `assert_system_admin`, `platform_*` functions, research export columns |
| `20261202000013_phase4_restrict_admin_raw_telemetry.sql` | `readings_read`: system administrators see raw readings only of lab devices and currently-consenting households; `platform_device_quality()` |

No existing migration was edited. Tested: fresh initialisation; 0005 → latest with data (the real
`jk_dev` path), 0006 → latest, Phase 1.1 → latest; ingestion as `jk_service` after upgrade.

## 23. Query optimisation

Hybrid reads replace a 1-million-row window scan with ≈ 720 primary-key rows plus at most two raw
hours; the per-hour summary function is the only raw aggregation path and is index-range bounded.

## 24–28. Benchmarks, datasets, results, storage, ingestion

[`DATABASE_PERFORMANCE_BENCHMARKS.md`](../database/DATABASE_PERFORMANCE_BENCHMARKS.md) and the JSON file.

| Scenario | Raw (Phase 3) median | Hybrid median |
|---|---|---|
| 2.5 s, 7 days | 1,630 ms | **50 ms** |
| 2.5 s, 30 days (1.04 M readings) | 8,438 ms | **68 ms** |
| 10 s, 30 days | 1,711 ms | 60 ms |
| 8 households, 7 days | 384 ms | 33 ms |
| 24 h (15-min buckets, raw by design) | 218 ms | 232 ms |

Worker: 2,083 hours in 15.4 s; backfill: 731 hours in 80 s; validation 2,000/2,000 identical;
equivalence 7/7; ingestion trigger cost below measurement noise (4.5 vs 4.7 ms median); summaries 1.18 MB
for 2,803 hours (0.23 % of 523 MB raw). Unprocessed fallback is ≈ 33 % slower than the Phase 3 path. Caches
were not flushed (PostgreSQL was not restarted).

## 29–41. Platform features

| Area | Implementation |
|---|---|
| Overview | 11 metric tiles with definitions, device status chart (now only), insights, recent platform events |
| Households | anonymous references, search/filters (status, device, issues), sorting, server paging (25), detail with lifecycle, seats, masked devices, 30-day incident counts; **no** archive/suspend/delete |
| Device fleet | provisioning, 9 filters + firmware filter + search, live vs last-reported, details (identity, reported state, credential state, 24 h quality), actions |
| Connectivity | device-time-weighted fleet coverage from summaries, pending evidence, distribution, daily chart, repeated interruptions; no invented latency/RSSI history |
| Incidents | provenance split, daily severity, type, active now, acknowledgement timing suppressed below 5 incidents / 3 households |
| Notifications | configuration state, accepted/failed/not attempted, reasons, subscriptions (no endpoints/keys), daily chart; nothing is sent |
| Firmware | inventory chart, unknown versions; no obsolescence labels; protocol version not reported by firmware |
| Provisioning security | 256-bit secrets (SHA-256 stored), 40-bit single-use pairing codes; new reissue / decommission (unpaired only); paired rotation needs confirmation (409 otherwise); audited; secrets only in component memory, `no-store` |
| Platform audit | platform events only (no household or `auth.*` rows), categories, dates, search, keyset paging, safe detail allow-list; new events `platform.access_denied`, `platform.export`, `platform.report`, `platform.research_export`, `device.pairing_code_reissued`, `device.decommission`, `maintenance.retention` |
| Health | connection, measured latency, size, migrations, runtime role privileges, app version/build/process uptime (not availability), auth/push/cron config, rollups and maintenance runs, storage (measured sizes, estimated rows) |
| Retention | raw deleted only after summarisation, 7-day database floor, 400-day summaries, dry run, audited ([guide](../setup/ANALYTICS_MAINTENANCE_GUIDE.md)) |
| Research | consent rule, provenance composition, quality, purpose-bound pseudonymised hourly export, export history ([privacy](../security/RESEARCH_DATA_PRIVACY.md)) |
| Insights | 16 deterministic rules with evidence, window, severity, next step, destination |

## 42–43. Reports and CSV protections

`/platform-report` (A4, separate guarded route reusing the Phase 3.1 print architecture): identity,
period, classification, disclaimer, summary, fleet, incidents, firmware, database and maintenance,
research, limitations. PDFs: `docs/reports/screenshots/phase-4/platform-report-a4-{en,kn,hi}.pdf`
(2 pages each, A4, full-width content, no controls). Every page of all three was inspected; after the
final regeneration (only a "--" wording change) the English PDF was re-inspected, the Kannada and Hindi
ones were not re-opened. CSV: six aggregate datasets;
system administrator only; validated period; ≤ 1,000 rows; shared formula-safe escaping; `private,
no-store`; audited; no names, emails, secrets or household sensor values (tested).

## 44–45. Physical tenancy

[`PHYSICAL_TENANCY_PHASE_4_5_PROPOSAL.md`](../architecture/PHYSICAL_TENANCY_PHASE_4_5_PROPOSAL.md):
options compared; Option C design (control plane, tenant databases, router, aggregate push). **Separate
physical databases per household are not implemented**; no proof of concept was built in Phase 4.

## 46–50. UI/UX, tutorials, languages, accessibility, responsiveness

Dedicated shell: desktop sidebar with role badge, mobile section bar + accessible dialog menu,
engineering tools grouped; cream/forest-green tokens, gold warnings, red only for critical; no new
chart library. Tours: `plat_overview`, `plat_households`, `plat_devices`, `plat_analytics`,
`plat_notifications`, `plat_research`, `plat_health`, `plat_reports` (driver.js, skip/replay, persisted,
reduced motion). ≈ 360 new strings per language; Kannada and Hindi are my translations and **need
native-speaker review** (technical terms in particular). Axe (WCAG 2.0–2.2 A/AA): 0 violations on 9
platform pages in 3 languages at 390 px. Fixes found: brand link accessible name (shared component),
focusable scroll regions. Layout measured at 320, 360, 375, 390, 393, 414, 430, 768, 1024, 1440 and
844×390, plus larger text at 320/390/1280: no overflow, charts inside cards. Manual checks not
performed: screen reader walk-through, keyboard-only full session. Automated scans do not establish
full WCAG compliance.

## 51. Dependency changes

None (`package.json` scripts only: `db:roles`, `analytics:rollup`). `npm audit`: 0 vulnerabilities.

## 52–57. Test results (final code)

| Command | Result |
|---|---|
| `npm run lint` | 0 problems |
| `npm run typecheck` | 0 errors |
| `npm test` | **305 / 305** (21 files; 69 new) |
| `npm run build` | success (`/system` 269 kB, `/system/households` 122 kB first load) |
| `npm run test:e2e` (5 sequential groups, final build) | **62 passed, 0 failed, 4 skipped** (screenshot specs, by design) — see notes below |
| `npm run test:e2e:dev` | **5 / 5**; no `frame.join` / "is not a function" |
| `SHOTS=1` screenshot specs | Phase 4: 1/1 (23 PNG + 3 PDF) |
| `npm run test:fw` | detection parity: all checks passed |
| `npm run test:py` | 6 / 6 |
| `python scripts/contrast.py` | 33 pass, 0 fail |
| `npm audit` | 0 vulnerabilities |

New test files: `phase4-roles` (9), `phase4-rollups` (12), `phase4-platform` (11), `rollup-domain` (15),
`platform-domain` (7), upgrade path (+1), route guards (+~15), `phase4-system.spec.ts` (5).
Notes on the final e2e runs (all on the final build):
* One run of groups 1 and 3 is **not counted**: the computer went to sleep during it (one test spanned
  46.8 minutes, the run 5.6 hours) and a request timed out; in the same run the Phase 3.1 Reports-page
  disclaimer check briefly saw the hidden streamed copy (the intermittent streaming race described in
  the Phase 3.1 report; page not changed in Phase 4). Both groups were re-run immediately: 21/21 and
  12/12. The assertion was not weakened.
* The Phase 4 change to `/system/security` (redirect) first made `flows.spec` "engineer console" fail 1 in
  3 (the in-page redirect ran client-side after load and raced the next navigation). Fixed with an
  HTTP-level redirect; 5/5 repeated runs, then the full group 15/15.

Defects found by the new tests and fixed: missing `INTO` in two platform functions; household search case;
monitored > measured with a look-back piece; float-tie rounding; chart colours undefined from a client
module in server pages; mobile bar overflow at 768 px.

## 58. Existing functionality preservation

All Phase 1–3.1 suites pass unchanged except: test harness now connects through restricted logins;
`/system/security` redirects (HTTP 307, `next.config.ts`) to `/system/activity` (the old view listed
household and sign-in events); system administrators no longer see raw readings of non-consenting
households in the engineering console (migration 0013);
rotating a **paired** device's secret now requires `confirmPaired: true`; engineering pages gained an
`<h1>`; `purge_old_readings` skips unsummarised raw readings.

## 59. Known limitations

* Physical per-household databases outstanding (Phase 4.5).
* Restricted logins not yet adopted on `jk_dev` (owner action).
* SECURITY DEFINER functions still owned by the superuser locally.
* No heartbeat history; connectivity inferred from telemetry.
* Live ESP32, valve, Web Push, email, Supabase and Google sign-in unverified.
* The throwaway test logins (`jk_app_test`, `jk_worker_test`, `jk_app_e2e`) and the group roles are
  cluster-wide. An enabled test login could connect to `jk_dev` (PUBLIC has CONNECT) and, by setting the
  JWT-claims setting, act as any user whose id it knows. They are therefore disabled
  (`NOLOGIN PASSWORD NULL`) outside test runs; verified after the final run. To remove them entirely:
  `DROP ROLE jk_app_test, jk_worker_test, jk_app_e2e;`. Revoking PUBLIC CONNECT on `jk_dev` is an
  owner decision and was not done.
* Fleet coverage ignores the partial first hour after pairing; notification "revoked after failures"
  cannot distinguish expiry from repeated failure.
* Translations need native review.

## 60. Remaining architectural risks

Shared-database tenancy; definer functions as superuser; `jk_service` row-wide access; maintenance not
scheduled automatically (stale summaries degrade to raw speed, never to wrong figures); RLS rewrite
relies on one household per account (Phase 3).

## 61. Development database upgrade

[`PHASE4_DEV_DATABASE_UPGRADE.md`](../setup/PHASE4_DEV_DATABASE_UPGRADE.md).

## 62. Maintenance execution

[`ANALYTICS_MAINTENANCE_GUIDE.md`](../setup/ANALYTICS_MAINTENANCE_GUIDE.md).

## 63. Git

Branch `feature/phase-4-system-admin-platform-intelligence`, 11 commits after `cf83a17`
(roles · rollups · refinements + benchmark · platform backend · console · e2e + fixes · colours/plurals +
artefacts · documentation · translations · report · final-review fixes: test-login teardown, migration
0013, HTTP redirect, regenerated artefacts). Not pushed, merged or deployed.

## 64. Recommended Phase 5 scope

Normal-user safety intelligence as planned, plus small Phase 4 follow-ups: adopt `jk_app` on `jk_dev`;
non-superuser owner for definer functions; schedule
the maintenance worker; native-speaker translation review; Phase 4.5 tenancy decision.

## Confirmation of `jk_dev` preservation

Accessed only through read-only transactions (baseline and final checks). Final state identical to the
start: 5 migrations, 2 households, 4 memberships, 3 devices, 0 readings, no Phase 4 objects. Only the
isolated `jk_test`, `jk_e2e`, `jk_upgrade` and the temporary `jk_bench_p4` (dropped by exact name) were
written.

## Task status

| Task | Implementation | Verification | Final status |
|---|---|---|---|
| P4-01 Baseline and branch | branch from `cf83a17`; baseline 236/236; `jk_dev` state recorded read-only | re-run | Completed and verified |
| P4-02 System admin authority | DB-sourced role; page, route, service and SQL guards; denials audited; raw telemetry limited to consent (0013) | route-guard test, HTTP and SQL tests, e2e | Completed and verified |
| P4-03 Least-privilege roles | `jk_service`, `jk_maintenance`, `jk_app`, `jk_worker`, hardening, provisioning script | role tests, suites on restricted logins, upgrade test | Completed and verified on isolated databases; **adoption on `jk_dev` blocked pending your authorisation** |
| P4-04 Aggregation schema | migration 0011 | integration tests | Completed and verified |
| P4-05 Incremental engine | trigger + SKIP LOCKED worker + CLI + `--watch` | concurrency, idempotence, interruption tests | Completed and verified |
| P4-06 Backfill | resumable windowed backfill, dry run, validate | integration, upgrade test, benchmark | Completed and verified |
| P4-07 Duplicate/late/out-of-order | unique key, late marks, query-time links | integration tests | Completed and verified (exact dedup limited to firmware boot/sequence) |
| P4-08 Raw vs aggregate consistency | hybrid reads, exact sums | brute-force oracle, hybrid == raw, benchmark 7/7 | Completed and verified |
| P4-09 Benchmarks | `bench-rollups.ts`, scenarios A–D | isolated clean run | Completed and verified (caches not flushed; no concurrency or cold-disk test) |
| P4-10 Admin dashboard | shell, sidebar, mobile menu, 9 sections | e2e, axe, 11 viewports | Completed and verified |
| P4-11 Overview | metrics with definitions, chart, insights, activity | e2e, unit | Completed and verified |
| P4-12 Households | anonymous registry, filters, detail, no destructive actions | SQL privacy tests, e2e | Completed and verified |
| P4-13 Device fleet | list, filters, detail | e2e | Completed and verified |
| P4-14 Connectivity analytics | device-time-weighted fleet coverage, pending evidence | unit + integration | Completed and verified |
| P4-15 Incident analytics | aggregates, provenance, suppression | integration | Completed and verified |
| P4-16 Notification monitoring | configuration, outcomes, reasons, subscriptions | integration, e2e | Implemented but not verified with live Web Push (unconfigured locally) |
| P4-17 Firmware inventory | inventory chart, no obsolescence labels | e2e | Completed and verified (protocol version not reported by firmware) |
| P4-18 Provisioning security | reissue code, decommission unpaired, confirmed rotation | e2e (409 checks, flows) | Completed and verified (no live hardware) |
| P4-19 Platform activity | platform-only audit view, new events | e2e, unit | Completed and verified |
| P4-20 Health | DB, role, rollups, app, storage | integration, e2e | Completed and verified |
| P4-21 Retention | rollup-aware purge, 7-day floor, dry run | integration | Completed and verified (not run on `jk_dev`) |
| P4-22 Research privacy | consent at query time, pseudonymised export, lab export default-deny | integration | Completed and verified |
| P4-23 Reports and exports | A4 report (en/kn/hi), 6 CSV datasets | e2e, PDFs inspected | Completed and verified |
| P4-24 Insight engine | 16 deterministic rules | unit | Completed and verified |
| P4-25 Physical tenancy | assessment, Option C design, Phase 4.5 plan | — | **Partially implemented / Deferred** (no proof of concept; separate databases not implemented) |
| P4-26 Admin tutorials | 8 tours in 3 languages | overview tour exercised in the browser; others not run end to end | Implemented but not verified (7 of 8 tours) |
| P4-27 Languages and accessibility | ~360 strings × 3, axe clean | parity test, axe 3 languages | Partially implemented (native-speaker review and manual screen-reader checks outstanding) |
| P4-28 Responsive and frontend | 11 viewports + larger text, server-side aggregation | e2e | Completed and verified |
| P4-29 Testing | 305 unit/integration, 62 production e2e, 5 dev e2e, fw, py, contrast, audit | final runs | Completed and verified |
| P4-30 Documentation and Git | report, 11 supporting documents, screenshots, PDFs, 11+ commits | — | Completed |
