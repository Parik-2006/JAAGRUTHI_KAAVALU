# Jaagruthi Kaavalu: master software completion report (Phase 5.1)

Branch `feature/phase-5-1-final-software-completion`, final Phase 5.1 code commit `8101b52` (documentation `1fba050`), 8 December 2026; closed by Phase 5.2 (see `JAAGRUTHI_KAAVALU_FINAL_APPLICATION_CLOSURE_REPORT.md`). Nothing was pushed, merged or deployed, and Phase 6 was not started.

The detailed evidence is in these companion documents, and this report links to them instead of repeating them:

| Document | What it holds |
|---|---|
| [MASTER_SOFTWARE_REQUIREMENTS_TRACEABILITY.md](MASTER_SOFTWARE_REQUIREMENTS_TRACEABILITY.md) | every original and phase requirement, with evidence and status |
| [FINAL_SOFTWARE_TEST_MATRIX.md](FINAL_SOFTWARE_TEST_MATRIX.md) | every suite, its command, the final results and the logs |
| [FINAL_SOFTWARE_ACCEPTANCE_CHECKLIST.md](FINAL_SOFTWARE_ACCEPTANCE_CHECKLIST.md) | scenarios A to J, one recorded result per step |
| [FINAL_SOFTWARE_SECURITY_AUDIT.md](FINAL_SOFTWARE_SECURITY_AUDIT.md) | findings, controls, dependency audit, remaining risks |
| [../architecture/MASTER_SYSTEM_ARCHITECTURE.md](../architecture/MASTER_SYSTEM_ARCHITECTURE.md) | 22 diagrams of the final system |
| [../database/FINAL_DATABASE_ARCHITECTURE.md](../database/FINAL_DATABASE_ARCHITECTURE.md) | control plane, household schema, roles, lifecycle |
| [../setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md](../setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md) | the owner-approved procedure for `jk_dev` |
| [../setup/FINAL_LOCAL_SETUP_GUIDE.md](../setup/FINAL_LOCAL_SETUP_GUIDE.md), [FINAL_DAILY_STARTUP_GUIDE.md](../setup/FINAL_DAILY_STARTUP_GUIDE.md), [FINAL_BACKUP_AND_RECOVERY_GUIDE.md](../setup/FINAL_BACKUP_AND_RECOVERY_GUIDE.md), [SOFTWARE_TROUBLESHOOTING_GUIDE.md](../setup/SOFTWARE_TROUBLESHOOTING_GUIDE.md) | setup and operations |
| [../hardware/PHASE6_SOFTWARE_HANDOFF.md](../hardware/PHASE6_SOFTWARE_HANDOFF.md) | what Phase 6 can rely on |

## 1. Executive summary

Phase 5.1 started from the finished Phase 5 code and audited everything from Phase 0 to Phase 5 against the code and the tests, not against earlier reports.

The audit found real defects, and all of them are fixed:
- household pages crashed or returned 500 in database tenancy mode while a household database was being prepared or upgraded;
- a closed household database leaked a raw PostgreSQL error naming the database;
- there was no Content-Security-Policy;
- anyone who knew an email address could keep that account locked out;
- an unknown address showed the bare framework 404 page;
- a summary card broke words in the middle;
- in database mode, 9 of 25 simultaneous status requests were refused because a full pool cache refused at once instead of waiting (cause now proven from the recorded benchmark);
- a connected physical device that had stopped sending valid gas readings could still show "Monitoring active";
- the A4 platform report said one database per household was "not implemented";
- on a phone, two engineering pages were wider than the screen in Kannada, which pushed the tour's Next button off-screen, and the overflow checks could not see it because they measured against the zoomed-out width;
- the "call only from outside" note was missing next to the call buttons on Home and on the household-database state screens.

It also closed test gaps that earlier phases had left open:
- a browser suite that runs the whole application in database tenancy mode (until now this had only been tested below the browser);
- the full tutorial lifecycle for all 26 tours, not only the 8 platform ones;
- tests for a failed shut-off, a failed push, losing and regaining the network, and restoring an older backup.

The final regression on the final code is incomplete by the owner's decision: Vitest 417/417 (`3449b53`, Phase 5.2), lint, typecheck, firmware, Python 6/6, contrast 33/33 and audits clean (`3449b53`); cold-development 5/5 and database-mode browser 6/6 (`8101b52`); the production build and the full production browser suite were **not executed** on the final code (the build worker crashed under low memory on `8101b52`; on 16 December 2026 the owner chose manual acceptance instead; see FINAL_SOFTWARE_TEST_MATRIX.md).

The software is complete and verified on isolated databases. (Written 8 December; superseded by Phase 5.2, which adopted `jk_dev` on 15 December 2026.) It was not then adopted on the owner's development database `jk_dev`, which was then at migration 5 of 16, runs as the PostgreSQL superuser and has no household databases. The Phase 5.1 prompt (SW-33) classes this as an acceptance blocker, and changing `jk_dev` needs the owner's separate approval. The decision is therefore **Outcome 2: implementation verified, owner adoption pending** (§54).

## 2. Original project objectives

Jaagruthi Kaavalu is a household LPG safety system: an ESP32 with MQ-6, MQ-2 and DHT22 sensors, a buzzer, LEDs and a shut-off relay, plus a mobile-first web application for the family, the household administrator and the system administrator. The objectives carried into Phase 5.1 were:
- one separate PostgreSQL database per household;
- three family seats plus one administrator;
- three roles;
- English, Kannada and Hindi;
- the original logo, and the cream and forest-green design;
- no mandatory paid service;
- honest safety wording: no false "all clear", and no claim that the gas is off because a command was accepted.

The full list with status is in the traceability matrix §1 to §5.

## 3. Actual repository state

| Item | Value |
|---|---|
| Stack | Next.js 15.5 (App Router), React 19.3, TypeScript strict, Tailwind, postgres.js, zod 4, next-intl, web-push, Playwright, Vitest |
| Shared-schema migrations | 16 (`supabase/migrations`) |
| Household-database schema versions | 2 (`supabase/tenant`) |
| Tables | 45 in the shared/control-plane schema, 21 in each household database |
| API route files | 62 |
| Pages | 44 (plus the not-found and error pages added in Phase 5.1) |
| Tutorials | 26 (12 household, 8 platform, 6 engineering tools) |
| Translation entries | 2,030 per language, identical key sets in en, kn and hi |
| Firmware | `firmware/` (ESP32, unchanged in Phase 5.1) |
| ML | `ml/` (simulated dataset, unchanged in Phase 5.1) |

The working tree is clean at the final commit (§55). Untracked local files are ignored on purpose: `.env.local`, `ml/artifacts/`, `ml/data/simulated_dataset.csv`, build caches.

## 4. Complete phase-by-phase implementation status

The counts are the requirement rows of the traceability matrix §6. "Verified" means an automated test or recorded run on the final code exercises it; "isolated" means on throwaway databases only.

| Phase | Requirements verified | Requirements corrected in 5.1 | Missing functionality implemented in 5.1 | Final test evidence | Remaining blockers | Final status |
|---|---|---|---|---|---|---|
| 0 Foundation (architecture, database, device API, routes) | architecture rows of matrix §1, all verified or verified isolated | none | none | build, unit/integration, flows "device API over HTTP" | none in software; real ESP32 is Phase 6 | Complete |
| 1 / 1.1 UI, branding, stability, offline, accessibility | 4 of 4 | not-found and error pages branded and translated | root `not-found.tsx`, `error.tsx` | g1, dev suite, a11y sweeps | manual screen-reader pass (owner) | Complete in software |
| 2 Authentication and households | 4 verified, 2 recorded as not implemented (MFA, account deletion) | targeted lockout closed (known-device cookie) | known-device cookie | auth-hardening, household-security, phase2-household | none | Complete; MFA and account deletion remain documented gaps outside the original scope |
| 3 / 3.1 Analytics, reports, CSV, print, languages | 4 of 4 | no-data summary value size and word breaking | none | phase3-analytics, phase3-1-layout, A4 PDFs | native-speaker review | Complete in software |
| 4 Platform administration, roles, rollups, research, maintenance | 6 verified (two isolated), 1 partial (languages), 1 known limitation | none | none | phase4-system, rollup and role tests, tutorials | `jk_dev` role adoption (owner) | Complete in software, adoption pending |
| 4.5 Database per household | 13 rows: 11 verified or verified isolated, 1 done (report), 1 owner action | three defects (55000 error, pages in non-ready states, print 500); report placeholders filled | browser suite in database mode | `tests/tenancy/*`, `test:e2e:tenancy` | `jk_dev` adoption (owner, acceptance blocker) | Verified (isolated), adoption pending |
| 5 Intelligent household safety | 25 tasks: 23 verified, 2 partial (P5-18 real phone install; P5-09 real push delivery is external) | none in code; claims checked | tests for scenarios H, E-6, E-7 | phase5 suite, safety tests, benchmark | real push, real phone install (external) | Complete in software |

## 5. Requirement traceability

The full matrix is [MASTER_SOFTWARE_REQUIREMENTS_TRACEABILITY.md](MASTER_SOFTWARE_REQUIREMENTS_TRACEABILITY.md). It was built from the code and the suites. Where an earlier report and the code disagreed, the code was checked and the difference is recorded. For example, the Phase 1.1 offline page was English-only and has been trilingual since Phase 5, and the platform tutorials were not all browser-tested in Phase 4.

## 6. Missing features identified

| # | Gap found in the audit | Phase |
|---|---|---|
| M1 | No browser test of the application in database tenancy mode | 4.5 |
| M2 | Household pages had no honest state for a household database that is being prepared, needs an upgrade or is unreachable | 4.5 |
| M3 | No Content-Security-Policy | security |
| M4 | Targeted sign-in lockout risk (Phase 2) still open | 2 |
| M5 | Default framework 404 and no root error page | 1.1 |
| M6 | Tutorial lifecycle browser-tested for 8 of 26 tours | 4 / 5 |
| M7 | No browser test for a failed shut-off, a failed push, network loss and recovery, system health in database mode | 5 |
| M8 | No test that restoring an older backup cannot revive a removed member or an expired command | 4.5 |
| M9 | Phase 4.5 report had 23 unfilled placeholders | 4.5 |
| M10 | No Phase 5.1 performance measurement on the final code | 5 |

## 7. Missing features implemented

| # | Implementation | Commit |
|---|---|---|
| M1 | `tests/e2e-tenancy/` and `npm run test:e2e:tenancy`: production build as the restricted login, three real household databases, device, alert, family response, shut-off, upgrade state, system health | `5000d51`, `b54c856` |
| M2 | `HouseholdDataState` (preparing, upgrade, unavailable) in `/app`, onboarding and print, in three languages; keeps "leave first" and the 1906 call | `5000d51`, `93be5cf` |
| M3 | CSP on every response; zod in jitless mode so nothing needs `eval` | `12c1c5e` |
| M4 | known-device cookie with its own failure bucket | `5000d51` |
| M5 | branded, translated `not-found.tsx` and root `error.tsx` | `e41fe12` |
| M6 | the lifecycle test now runs for all 26 tours, desktop and phone, Kannada and Hindi, reduced motion | `b54c856` |
| M7 | tests for E-6, E-7, H and G-11 | `64e7221`, `b54c856` |
| M8 | scenario I restore test | `64e7221` |
| M9 | report filled from the recorded benchmark file, git and the Phase 5 baseline; anything not recorded says so | `5796f32` |
| M10 | household benchmark on the final code and a back-to-back A/B against the Phase 5 code | `2ee0ada` |

## 8. Defects discovered

| ID | Defect | Phase | Severity |
|---|---|---|---|
| D1 | In database mode, onboarding and `/app` threw "Application error" while the new household's database was being provisioned (also for upgrade-required and unreachable) | 4.5 | High (the household's first screen broke) |
| D2 | Print layout and report returned HTTP 500 in the same states | 4.5 | Medium |
| D3 | A household database refusing connections (SQLSTATE 55000) escaped the router as a raw error naming the database | 4.5 | Medium |
| D4 | No Content-Security-Policy | security | Medium |
| D5 | Zod's eval probe would be blocked by the new CSP on three pages | 5.1 (found while adding CSP) | Low |
| D6 | Targeted sign-in lockout of a known email | 2 | Medium |
| D7 | Unknown addresses and other households' incidents showed the unbranded, English-only framework 404 | 1.1 | Low |
| D8 | No-data summary values used the large size and broke mid-word ("acknowledgem / ent") | 3.1 | Low |
| D9 | Phase 4.5 report incomplete (placeholders) | 4.5 | Low (documentation) |
| D10 | Documentation errors: household database prefix written as `jk_h_` (it is `jk_t_`), wrong response names, wrong UI strings, wrong test file names, README service worker v3 (it is v4), runbook protected-database guard | docs | Low |
| D11 | `e2e` sign-in request failed once with `read ECONNRESET` (phase2-ui) | test infrastructure | Unknown (§10) |
| D12 | In database mode, 9 of 25 simultaneous status requests failed with `TENANT_POOL_SATURATED` (Phase 4.5 benchmark) | 4.5 | Medium (households refused under load) |
| D13 | A connected physical device whose last valid gas reading was old still showed "Monitoring active" | 5 | High (safety wording) |
| D14 | The A4 platform report said one database per household was "not implemented" | 4 / 4.5 | Low (wrong statement in a report) |
| D15 | The "call only from outside" note was shown in the emergency overlay but not beside the call buttons on Home and the household-database state screens | 5 | Low |
| D16 | The phone tutorial test (all tours, Kannada and Hindi, one test) ran past 25 minutes inside the full suite and had to be stopped | test infrastructure | Low |
| D17 | `phase4-system` "mobile section menu…": a click on a household link did not navigate within 5 s, once | test infrastructure | Unknown (§10) |
| D18 | On a phone, `/system/telemetry` and `/system/analysis` were wider than the screen once a lab virtual device existed (its Kannada label made the device picker 531 px wide at 320 px); the browser zoomed out and the guided tour's Next button left the visible screen | 1 (engineering tools) | Medium (phone layout; tour unusable on that page) |
| D19 | Every horizontal-overflow check compared the page with `innerWidth` or `clientWidth`, which a mobile browser widens when it zooms out, so overflowing pages passed on the phone profile | test infrastructure | Medium (hid D18) |

## 9. Defects corrected

| ID | Fix | Regression test | Status |
|---|---|---|---|
| D1 | `/app` layout and onboarding catch only tenancy errors and render `HouseholdDataState`; other errors still throw | tenancy-e2e tests 1 and 5 | Fixed |
| D2 | print layout and page render `HouseholdDataState` | tenancy-e2e test 5 (12 pages and the print report) | Fixed |
| D3 | router uses the pool manager's classifier (55000, 53300, 57P02, class 08) and answers 503 `TENANT_UNAVAILABLE` | `database-mode.test.ts` concurrent burst; classifier unit test | Fixed |
| D4 | CSP header (§35) | auth-hardening header and violation-sweep tests | Fixed |
| D5 | `z.config({ jitless: true })` | same sweep | Fixed |
| D6 | known-device cookie | `services.test.ts`, auth-hardening | Fixed |
| D7 | `not-found.tsx`, `error.tsx` | phase5 "unknown addresses…" in en, kn, hi with axe | Fixed |
| D8 | explicit size per tone, `overflow-wrap: break-word` | phase3 analytics and layout sweeps (320 px, kn, hi); screenshot `71-empty-analytics-en-desktop` | Fixed |
| D9 | report completed | n/a | Fixed |
| D10 | documents corrected | n/a | Fixed |
| D11 | not reproduced: the group passed 21 of 21 when run again, and not observed again (the production browser suite was not re-run on later code) | rerun | Observed once, cause not established |
| D12 | `pools.ts`: a request waits up to `acquireTimeoutMs` (5 s) for an idle pool, then refuses with 503 and Retry-After as before; slot reservation and the reference count are taken synchronously | `tenant-pools.test.ts` (4 new or tightened tests; 4 of them fail on the old code); concurrency benchmark §39 | Fixed |
| D13 | `deriveHomeState` also needs a recent valid gas reading for physical devices (`lastValidGasAt`) | `status.test.ts`; phase5 "a connected device whose valid gas readings are old…" | Fixed |
| D14 | the report names the server's mode (`tenancyShared` / `tenancyDatabase`) in three languages | phase4-system (shared), tenancy-e2e G-11 (database) | Fixed |
| D15 | `p5.em.callNote` beside the call buttons on Home and in `HouseholdDataState` | phase5 "call buttons work in English, Kannada and Hindi…" | Fixed |
| D16 | split into four tests (two languages × platform and household tours), each with its own budget; every click has its own timeout | the four tests passed in the tutorials run (31 of 31) | Fixed |
| D17 | none: passed 3 of 3 when repeated straight after; not observed again (the production browser suite was not re-run on later code) | rerun | Observed once, cause not established |
| D18 | the picker's label wraps and the `<select>` is limited to the available width (`b52b0ba`) | phase4-system "engineering pages with a lab virtual device fit a phone…" (fails on the old picker, passes on the fix); the tutorials spec now always has a lab virtual device; phone tours 12 of 12 in three consecutive runs | Fixed |
| D19 | one helper measures against the width the test set and reports a widened layout viewport; `measureLayout` and all four local copies use it (`8101b52`) | the whole browser suite (§42) | Fixed |

## 10. Root cause analysis

- **D1 and D2.** The API layer already failed closed with 503 for tenancy errors, but server components called household queries directly and had no handler. A server component exception becomes the framework's error page. The fix handles exactly the tenancy codes in the layouts, so nothing else is swallowed.
- **D3.** Two lists of "connection-class" errors existed, one in the pool manager and a narrower one in the router. The router's list missed 55000 (`object_not_in_prerequisite_state`, raised when `allow_connections` is false). There is now one classifier.
- **D4 and D5.** CSP was never part of the earlier security work. Adding it showed that zod 4 probes `new Function` at start-up.
- **D6.** Phase 2 rate-limited by email only. That stops guessing, but it lets a stranger lock the owner out. A per-browser bucket for browsers that already signed in is the OWASP device-cookie approach.
- **D7 and D8.** These are cosmetic pages and states that no screenshot had captured, so nobody had looked at them.
- **D11.** Playwright's request context reused a connection that the server reset. I couldn't establish why: the server's error output had nothing at that time, and it didn't happen again in the later Phase 5.1 browser runs (g2 rerun 21/21; the full `b043a5f` run). It's recorded rather than explained away.
- **D12.** The Phase 4.5 benchmark file records `saturationEvents: 9` and `cachedPools: 16` for 25 households, and 25 − 16 = 9. With 16 pools in use, `makeRoom()` found no idle pool to evict and refused at once. Two smaller races sat next to it: a new pool could be evicted between its creation and first use (its reference count was taken after an `await`), and two requests could both pass the size check and create more pools than allowed. The unit tests reproduce all three on the old code. The rerun of the same benchmark on the final code is in §39.
- **D13.** The status engine used `last_seen_at`, and command polls and event uploads refresh that too. So a device whose gas sensor path had stopped producing valid readings still looked "connected and fresh". Physical devices now need a valid gas reading within the same staleness window.
- **D14.** The sentence was written in Phase 4, before Phase 4.5 added database tenancy, and nobody re-read it afterwards.
- **D15.** The note was added to the overlay in Phase 5 but not to the other two places with call buttons.
- **D16.** One test drove all 26 tours on a phone twice, in Kannada and in Hindi, and under the full suite's load it overran its 25-minute limit. Splitting it gives each part a budget and a separate result; no assertion was removed.
- **D18.** The trace of the full-suite failure named the step (`sys_telemetry`, Next from step 0) and showed the overlay sized 501 × 1083 on a 390 × 844 phone, which only happens when the page is wider than the screen. The widest element was the device picker: a native `<select>` takes the width of its longest option, and an earlier spec had created a lab virtual device whose Kannada label is long. Run alone, the tutorials spec had no such device, which is why it passed in isolation and failed in the full suite. Popover stacking (z-index) was checked and was not the cause.
- **D19.** On a device profile with `isMobile`, Chrome lays out an overflowing page in a wider layout viewport and scales it down. `innerWidth` and `clientWidth` report that wider viewport, so "scrollWidth ≤ innerWidth" stays true however much the page overflows.
- **D17.** The test waits for the streamed list to settle before clicking, and the failure was once in four runs. I couldn't find a race in the page code (no client-side redirect on that page), so it is recorded, not explained.

## 11. Authentication architecture

Local authentication:
- scrypt password hashes;
- hashed session ids, verification tokens and reset tokens;
- server-side, revocable sessions;
- generic responses, so accounts can't be enumerated;
- per-email and per-source limits, plus the known-device bucket;
- `safeNext` against open redirects;
- same-origin checks on mutating requests;
- `SameSite=Lax`, `HttpOnly`, and `Secure` in production.

Supabase mode is kept as an option but was not exercised, because no Supabase project was used. Evidence: auth-hardening, auth-runtime, household-security, `services.test.ts`.

## 12. Household management

There are three family seats and exactly one administrator. The administrator may take a seat. Pending invitations reserve seats. Three layers enforce this:
- the service;
- the `enforce_member_cap` trigger;
- the `household_one_admin` unique partial index.

The rest of the lifecycle:
- invitations can be regenerated, revoked, expire and cannot be replayed;
- an administrator transfer needs a fresh password and the member's acceptance;
- archiving happens when the last administrator leaves.

Races are tested in `phase2-household.test.ts` (final seat, transfer against cancel). Scenario B in the checklist passes every step.

## 13. Tenant database architecture

In `TENANCY_MODE=database` the main database is the control plane, which holds:
- identity and sessions;
- the household registry;
- encrypted per-household credentials;
- provisioning jobs;
- synchronised platform projections.

Each household gets its own database `jk_t_<16 hex>` (`jk_tt_` in tests), with its own owner and login roles and schema version 2. The router:
- checks membership before it connects;
- fails closed with `TENANT_NOT_READY`, `TENANT_UPGRADE_REQUIRED`, `TENANT_UNAVAILABLE` or an identity mismatch;
- never falls back to the shared tables.

Each household has at most 2 connections, there are at most 16 cached pools, and 20 connections overall. Details: [FINAL_DATABASE_ARCHITECTURE.md](../database/FINAL_DATABASE_ARCHITECTURE.md).

## 14. Database privileges

The application runs as restricted logins (`jk_app`, `jk_service`, `jk_worker`, `jk_maintenance`), never as a superuser. Definer functions are owned by the non-superuser `jk_owner`. The provisioner has neither superuser nor BYPASSRLS. Household logins can CONNECT only to their own database, with no PUBLIC CONNECT. Evidence: `phase4-roles.test.ts`, `isolation.test.ts`, tenancy-e2e test 2. On `jk_dev` none of this is adopted yet (§49).

## 15. Database migrations

There are 16 forward-only migrations. They are applied by `npm run db:migrate`, which records what it applied and only applies new files. Household schemas are versioned and upgraded by `npm run tenancy -- migrate`. A household awaiting an upgrade is shown as "being upgraded", never read. `migration-upgrade.test.ts` applies the Phase 2 migration on top of a Phase 1.1 database with data and checks that nothing is lost or invalidated; every later migration is applied by each suite's database setup. No historical migration was edited in Phase 5.1.

## 16. Backup and recovery

Per household: `npm run tenancy -- backup` runs `pg_dump` as the household's owner role. The manifest carries no secrets. Before a restore, the backup is checked in a scratch database, and tampered files are rejected. `restore` replaces one household only.

The Phase 5.1 scenario I test restores an older backup after a member was removed and a shut-off command had expired. Neither came back to life:
- the old command is never delivered and becomes EXPIRED;
- the removed member is still refused.

Shared mode uses an ordinary `pg_dump`. Procedures: [FINAL_BACKUP_AND_RECOVERY_GUIDE.md](../setup/FINAL_BACKUP_AND_RECOVERY_GUIDE.md).

## 17. Normal-user functionality

Pages: Home, Alerts, incident detail, History, Safety & Help, Practice and Profile.

Home shows:
- one headline status from the explainable status engine;
- separate freshness facts for the phone and the device;
- emergency actions;
- readiness;
- next steps.

Missing or stale data is never shown as safe. An idle virtual device shows "Monitoring unavailable", and a household without a device shows "No device connected" (screenshot `71-empty-no-device-home-en-mobile`). Since Phase 5.1 a connected physical device whose last valid gas reading is older than the staleness window also shows "Monitoring unavailable", because connection alone says nothing about the gas sensors (D13).

## 18. Emergency software functionality

A genuine urgent incident opens the emergency screen. It has:
- "leave first" guidance;
- tap-to-call 1906, 112, 101 and 108;
- self-reported family responses;
- the shut-off request.

It doesn't loop animations, and tours never start over it. Every place with call buttons (the overlay, Home and the household-database state screens) says to call only from outside, in English, Kannada and Hindi; the phase5 test checks the note and the `tel:` links in all three languages and that each button is at least 44 px high. Command stages are shown as what they are: accepted, waiting for the device, delivered, device reported, failed, expired or unconfirmed. "Device reported" is followed by "A device report does not prove the gas is physically off." A failed command says "Do not assume the gas is off" (test E-7). A genuine incident takes precedence over practice.

## 19. Family coordination

Members record acknowledged, outside, or needs assistance. Everyone in the household sees the responses. The administrator overview shows counts only, not who answered what, and the system administrator sees platform totals only, with small counts hidden. In database mode the responses are stored only in the household's database (tenancy-e2e test 4).

## 20. Notification infrastructure

In-app alerts always work. Web Push needs VAPID keys, which this machine's `.env.local` does not have, so push is shown as "not configured" honestly. `vapid-local.test.ts` (Phase 5.1) generates a key pair and checks, against a stand-in push service on 127.0.0.1, that the request the server's `web-push` library builds is signed with the VAPID key (ES256 JWT verified with the public key; audience and subject claims correct) and that the payload is encrypted so only the subscribed browser's keys can read it. That is the local configuration path; it is not delivery by a real push service. The push design:
- bounded retries;
- an endpoint allow-list against SSRF;
- critical warnings that can't be switched off separately.

Push retries run per household database, and a household whose database is unavailable doesn't block the others (`97c7a6e`). The UI says "accepted by the push service", never "delivered to the phone". A failed push shows "not delivered" (test E-6). Real delivery to real phones was not tested, because it is external.

## 21. Household administration

The administrator has six sections: Overview, Family, Device, Analytics, Activity and Reports.

Analytics shows:
- raw ADC sensor lines, with gaps and configured threshold lines;
- coverage;
- incidents and acknowledgement times;
- notifications;
- commands;
- rule-based insights.

The administrator can export six private, formula-safe CSV files and print an A4 report in three languages. The screen report and the A4 document show the same snapshot.

## 22. System administration

The system administrator is a role recorded in the database. The platform console covers:
- overview;
- households, shown by reference only;
- the device fleet;
- analytics;
- notifications;
- research;
- reports;
- health.

In database mode, health shows the household databases by state, the pools and per-household references, with no names or emails (test G-11). The engineering tools (telemetry, events, analysis, simulation, lab, AI/ML) are for system administrators only, and each has its own tour (the tutorials test opens every one). Every denial is audited. The A4 platform report states the server's tenancy mode ("shared" or "one database per household"), checked in both modes (D14).

## 23. Telemetry analytics

Household analytics read summaries for complete, clean, processed hours and raw readings for everything else. Deep-equality tests check that this is identical to the raw-only reference path, in shared mode and inside a household database. The charts show raw ADC values (0 to 4095), not gas concentrations, and the UI says so.

## 24. Hourly aggregation

The incremental rollup worker:
- uses row locks and a generation counter, so a reading committed mid-claim is never lost;
- re-marks an hour when late readings arrive;
- rolls an interrupted batch back and retries it;
- has a resumable backfill;
- deletes raw readings only after their hour is summarised.

All of this is tested in `phase4-rollups.test.ts` (12 tests) and `maintenance.test.ts`.

## 25. Research privacy

Research export needs explicit consent per household. Exports are pseudonymised, small groups are suppressed, and household names and emails never appear on platform pages. Tested in the platform and research integration tests and in phase4-system.

## 26. Maintenance workers

`npm run tenancy -- worker` handles, in database mode:
- provisioning;
- device jobs;
- per-household rollups;
- platform synchronisation.

It uses job leases, bounded attempts and per-household back-off, so a failing household doesn't block the others. In shared mode, `npm run analytics:rollup -- --watch` and `npm run notifications:retry -- --watch` are the optional workers. Offline devices are detected on every status read and, optionally, by `GET /api/cron/offline-check`, which also runs due push retries. That route needs `CRON_SECRET` as a bearer token; it is not set on this machine, so the route refuses every caller (tested). Nothing installs a scheduled task.

## 27. Reports and exports

Household A4 report in en, kn and hi (`final-software/50-*.pdf`); platform A4 report (`51-platform-report-7d-en.pdf`); six household CSVs and the platform CSVs. Exports are private (`no-store`), scoped, bounded, formula-injection safe, and audited on the platform side.

## 28. Practice scenarios

Practice runs on a virtual device with a visible "practice" banner and a guided scenario with feedback. The call button is inert, the completion is saved, and a genuine incident interrupts practice. Analytics keeps practice separate from real data.

## 29. Offline architecture

The status poll runs every 4 seconds. When the network drops, Home says it is offline and shows the last information the phone received, without claiming to be monitoring. A shut-off is not queued while offline ("not sent"). When the network returns, a fresh status replaces the offline state on the same session (scenario H test).

## 30. PWA behaviour

Service worker shell v4 precaches the trilingual offline guide and the Kannada and Devanagari fonts. The manifest and icons are tested, and install guidance is on the Profile page. Installing on a real Android or iOS phone was not tested.

## 31. UI/UX

The original logo and the cream and forest-green theme are unchanged.

Phase 5.1 fixes:
- the not-found page;
- the error page;
- the summary value size.

Phase 5.1 added screenshots of states nobody had looked at:
- empty household;
- no device;
- empty analytics;
- not found;
- household creation;
- an open tutorial in English and Kannada.

Visual inspection covered the new captures (70 to 73, 60 to 62) and the earlier emergency, home, analytics and system captures. I didn't open every one of the 50 files individually.

## 32. Tutorials

There are 26 tours with real identifiers:
- household: `home`, `alerts`, `history`, `help`, `profile`, `practice`, `manage`, `family`, `device`, `analytics`, `activity`, `reports`;
- platform: `plat_overview`, `plat_households`, `plat_devices`, `plat_analytics`, `plat_notifications`, `plat_research`, `plat_health`, `plat_reports`;
- engineering: `sys_telemetry`, `sys_events`, `sys_analysis`, `sys_simulation`, `sys_lab`, `sys_aiml`.

`phase4-5-tutorials.spec.ts` drives each one through:
- start on the first visit;
- next and back;
- keyboard;
- the correct target, or the centred card when the target is absent;
- finish;
- no forced restart;
- replay;
- Escape and the close button;
- focus return.

It then repeats every tour on a phone in Kannada and Hindi with reduced motion. Result: the full run on `b043a5f` failed one phone Kannada tour (D18, fixed in `b52b0ba`); the 4 affected phone tours passed 12/12 in 3 consecutive runs on the fixed build; the full tour suite was not re-run on the final code. Tours never start over an active emergency.

## 33. Internationalisation

English, Kannada and Hindi have 2,030 entries each, and the key sets and placeholders are identical (`i18n.test.ts`). Every page is swept in all three languages for overflow and axe. The Kannada and Hindi texts, including the safety guidance, have **not** been reviewed by native speakers. That review is an owner action and is not claimed.

## 34. Accessibility

Automated checks:
- axe (WCAG 2.0/2.1/2.2 A and AA tags) on all main pages in three languages;
- viewport sweeps from 320 to 1440 px on household, member and platform pages, and from 320 to 1920 px (13 sizes including 1920×1080 and 844×390 landscape) on the analytics and report pages;
- larger text and reduced motion;
- keyboard operation of the tours and the member sheet;
- focus rings;
- 48 px emergency targets;
- contrast (`scripts/contrast.py`: 33 pairs, all pass).

The exact list of widths named in SW-26 (393, 414, 640 px) is not each covered; the nearest sizes are 390, 412 and 600 px. No manual screen-reader walkthrough was done, because no screen reader was available in this environment. This is not a claim of full WCAG compliance.

## 35. Security audit

Full audit: [FINAL_SOFTWARE_SECURITY_AUDIT.md](FINAL_SOFTWARE_SECURITY_AUDIT.md). Findings S1 to S5 were fixed in Phase 5.1 (D3 to D6 and D1/D2 here).

The CSP is:
- `default-src 'self'`;
- `script-src 'self' 'unsafe-inline'`, with no `unsafe-eval` in production;
- `connect-src 'self'`;
- `object-src 'none'`;
- `base-uri 'self'`;
- `form-action 'self'`;
- `frame-ancestors 'none'`.

`unsafe-inline` remains for the Next.js bootstrap, which is documented. This is a self-audit, not an independent penetration test.

## 36. API authorization

Every route goes through the shared `route()` wrapper. It checks:
- same-origin for mutating requests;
- body size before parsing;
- a Zod schema for every route that takes a body.

Authority is checked in the service and again in SQL through row-level security. `route-guards.test.ts` checks every API route file statically: each one must call a central guard (`requireUser`, `requireMember`, `requireHouseholdAdmin`, `requireSystemAdmin`, `requireRecentAuth` or `authenticateDevice`) unless it is on an explicit public list. The refusals themselves are tested over HTTP in household-security and phase4-system. Errors return a code, never a stack trace or a database name (D3).

## 37. Dependency audit

`npm audit` and `npm audit --omit=dev`: 0 vulnerabilities on the final lockfile. No dependency was added, removed or upgraded in Phase 5.1. The only `package.json` change is the new script `test:e2e:tenancy`. All dependencies are free and open source.

## 38. Repository cleanup

The marker search (TODO, FIXME, HACK, placeholder, "not implemented") over `src`, `scripts`, `supabase`, `firmware`, `ml`, `public` and `tests` found no unfinished work. The only hits are:
- loading skeleton comments ("placeholder blocks");
- a placeholder URL used to parse connection strings;
- a schema comment explaining a nullable column;
- the i18n test's own placeholder check.

No tracked log, backup or debug files were found. The temporary A/B worktree was removed (its `node_modules` link was removed first, so the main `node_modules` was untouched), and so was the read-only helper script. Nothing historical was deleted:
- reports;
- screenshots;
- migrations;
- firmware;
- ML;
- tests.

No files were moved.

## 39. Performance measurements

All numbers are from the test process on the same machine:
- 13th Gen Intel Core i5-1345U, 12 logical cores, about 17 GB RAM;
- Node 24.20.0, production build;
- shared mode on `jk_e2e`;
- 1 synthetic household with 201 incidents;
- 60 requests per endpoint and 12 loads per page.

Back-to-back A/B in one session (`docs/database/benchmarks/phase5-1-ab/`), Phase 5 code `50d695e` against Phase 5.1 code:

| Request | Phase 5 median / p95 (ms) | Phase 5.1 median / p95 (ms) |
|---|---|---|
| status poll (every 4 s) | 48.0 / 72.5 | 49.6 / 68.1 |
| alerts list (40) | 50.6 / 67.7 | 51.5 / 67.1 |
| alerts (200) | 60.3 / 74.7 | 57.6 / 74.1 |
| readiness | 37.5 / 52.3 | 39.1 / 53.4 |
| incident detail | 45.4 / 63.3 | 46.7 / 61.4 |
| `/app` page load | 610.5 / 887.5 | 615.0 / 818.9 |
| `/app/history` (month) | 1309.9 / 1641.7 | 1339.7 / 1430.3 |

There is no regression. The page loads are slower than the Phase 5 file recorded earlier the same morning (for example `/app/help` 142 ms then and about 600 ms now), and the old code shows the same slowdown when measured now. So the difference is the machine's state (about 4 GB free memory, browsers open), not the code, which is why the A/B pair is the comparison to use.

Historical results not re-measured in Phase 5.1 (same machine, recorded files):
- 30-day analytics on 1,036,800 readings: 100.8 ms median with hourly summaries (Phase 4.5);
- 30-day 8,438 ms raw against 68 ms hybrid (Phase 4);
- provisioning one household database: 5,240 ms;
- 9 of 25 simultaneous status requests failed under pool saturation in the Phase 4.5 benchmark (likely, not proven).

Not measured: browser bundle sizes per page, request counts per page, and memory per tenant.

## 40. Unit and integration tests

`npm test` (Vitest, unit, integration and tenancy, on `jk_test` and throwaway databases): 410/410 on `8101b52`; 417/417 on `3449b53` (Phase 5.2 adds 7 tests).

## 41. Tenancy tests

The `tests/tenancy/*` files run inside `npm test`:
- isolation (15);
- database-mode (15, including the Phase 5.1 burst, push-retry and restore tests);
- maintenance;
- platform;
- backup and legacy migration;
- credentials.

The browser suite `npm run test:e2e:tenancy`: 6/6 with `FINAL_SHOTS=1` on `8101b52` (a plain run on `8101b52` could not start its server because no production build existed at that moment: 1 failed "server did not start", 5 not run).

## 42. Browser regression tests

Production build, one worker, all `tests/e2e` files in one run: not executed on the final code (no production build; owner decision on 16 December 2026). Last full run: `b043a5f`, 117 passed, 1 failed (D18, fixed), 14 skipped. The screenshot and benchmark specs are skipped unless `FINAL_SHOTS=1` or `BENCH=1` is set; they are tools, not tests, and they were run separately.

## 43. Cold-development tests

`npm run test:e2e:dev` (a fresh `next dev` with the development CSP, sign-in and navigation without runtime errors): 5/5 on `8101b52`.

## 44. Firmware tests

`npm run test:fw` (detection logic parity between the firmware and the server): passed, "detection parity: all checks passed", run on `64e7221`. The firmware was not changed in Phase 5.1. No physical ESP32 was used.

## 45. Python and ML regression tests

`npm run test:py`: 6 passed, run on `64e7221`. ML code and data were not changed in Phase 5.1. The model is trained on simulated data only, and no accuracy claim is made.

## 46. Database security tests

Role and privilege tests (`phase4-roles.test.ts`), isolation (`isolation.test.ts`), RLS and anonymous-execution tests (`phase2-household.test.ts`), and the route guards are all part of `npm test` (§40).

After the final runs, a read-only check of the server showed: superseded: on 15 December 2026 (Phase 5.2) `jk_dev` was adopted with the owner's approval (`JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md` §6).

## 47. Backup and recovery tests

`backup-legacy.test.ts` (backup as owner, scratch verification, tamper rejection, single-household replace; the full legacy migration from discover to rollback) and the Phase 5.1 scenario I test are part of `npm test` (§40). The legacy test uses one database as both the legacy source and the control plane, which is the same topology as `jk_dev` in the runbook. The code refuses anything else (`LEGACY_SOURCE_NOT_CONTROL_PLANE`).

## 48. Acceptance scenarios

[FINAL_SOFTWARE_ACCEPTANCE_CHECKLIST.md](FINAL_SOFTWARE_ACCEPTANCE_CHECKLIST.md): A 9/9, B 8/8, C 8/8, D 10/10, E 8/8, F 7 pass + 1 partial, G 12/12, H 9/9, I 10/10, J 6 pass + 1 partial + 1 owner action; browser evidence from the runs named in the checklist legend.

## 49. Actual development environment status

Read-only checks in Phase 5.1 (nothing was changed):

| Item | `jk_dev` today | After adoption |
|---|---|---|
| Migrations applied | 5 of 16 | 16 |
| Data | 2 households, 5 profiles, 3 devices | kept |
| Application login | `postgres` (superuser) | restricted `jk_app` and friends |
| `TENANCY_MODE` | not set (shared) | `database` (if approved) |
| VAPID keys, tenant key ring | none | optional / required for database mode |
| PUBLIC CONNECT | granted | revoked |
| Superuser-owned definer functions | 27 | owned by `jk_owner` |
| Household databases | none | one per household (if approved) |

The procedure is [FINAL_DATABASE_ADOPTION_RUNBOOK.md](../setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md): back up first, then forward migrations, restricted roles, ownership adoption, and optionally the legacy migration and cutover, each with verification and rollback. Every command in it already exists in the repository and is exercised on throwaway databases.

The whole runbook was rehearsed on 8 December 2026 on a restored copy of `jk_dev` (`jk45_adopt_rehearsal`, test-prefixed household databases, rehearsal-only role names), from the backup to the cutover, the application running in database mode as the restricted login, a household backup and verified restore, and the rollback. Every step passed, and all 5 accounts, their password hashes, the 4 memberships and the 3 devices were byte-identical (by fingerprint) to `jk_dev` before and after. `jk_dev` itself was only read, and a second inventory afterwards matched the first. Plan, affected record counts, backup and rollback, and the step-by-step result: [JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md](JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md).

## 50. Remaining owner actions

| Action | Blocks software acceptance? |
|---|---|
| Approve and run the `jk_dev` adoption (runbook Parts A to C; Part D for database-per-household) | Yes (SW-33) |
| Native-speaker review of Kannada and Hindi, safety text first | No for software, but needed before real users |
| Manual check on a real Android and iOS phone (install, push permission, offline) | No |
| Manual screen-reader walkthrough | No |
| Decide on MFA for administrators and on account deletion | No |

## 51. Unverified external services

Real Web Push delivery, real email delivery, Supabase hosting, Google sign-in, any hosted database, and production deployment. The code paths exist and are tested with mocks or local stand-ins (local mailbox, mocked push sender).

## 52. Unverified physical hardware

ESP32, MQ-6, MQ-2, DHT22, LEDs, buzzer, relay and valve, and the real radio link. The device API contract and the firmware detection logic are tested in software. Phase 6 must start with the checks in [PHASE6_SOFTWARE_HANDOFF.md](../hardware/PHASE6_SOFTWARE_HANDOFF.md).

## 53. Remaining software risks

- One PostgreSQL server for everything. The web process holds the tenant key ring, and the provisioner's CREATEROLE is powerful (Phase 4.5).
- The connection ceiling (about 64 household connections per server) and the Phase 4.5 pool-saturation result under 25 simultaneous households.
- Status is polled every 4 s, not pushed, so alerts can reach the page up to about 4 s late.
- CSP keeps `unsafe-inline`.
- No MFA. Rate limits are per process.
- Fleet coverage ignores the partial first hour after pairing (documented).
- The single `ECONNRESET` in the browser suite (D11) is unexplained.

## 54. Final acceptance decision

**Outcome 2: IMPLEMENTATION VERIFIED, OWNER ADOPTION PENDING.**

> **Phase 5.2 update (16 December 2026):** the owner approved the adoption and it was performed on 15 December 2026 (`JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md` §6). The current decision is in `JAAGRUTHI_KAAVALU_FINAL_APPLICATION_CLOSURE_REPORT.md`.

Outcome 1 is not available. SW-33 makes outstanding adoption on `jk_dev` an acceptance blocker, and Section 6 requires adoption to be "completed or awaiting a specifically identified owner-approved action". `jk_dev` is still at migration 5 of 16 and runs as the superuser. The identified action is the adoption runbook.

Outcome 3 does not apply:
- every required software feature from Phases 0 to 5 is implemented;
- every confirmed defect is fixed;
- the final regression on the final code is incomplete by the owner's decision: Vitest 417/417 (`3449b53`, Phase 5.2), lint, typecheck, firmware, Python 6/6, contrast 33/33 and audits clean (`3449b53`); cold-development 5/5 and database-mode browser 6/6 (`8101b52`); the production build and the full production browser suite were **not executed** on the final code (the build worker crashed under low memory on `8101b52`; on 16 December 2026 the owner chose manual acceptance instead; see FINAL_SOFTWARE_TEST_MATRIX.md);
- every scenario step has a recorded result.

The items left outside acceptance are the ones Section 7 says may stay outside: hardware, live services, and native-speaker and manual reviews.

## 55. Git branch and commit information

| Item | Value |
|---|---|
| Branch | `feature/phase-5-1-final-software-completion` (created from `a6562cc`, the Phase 5 documentation commit; Phase 5 code `50d695e`) |
| Final commit | `8101b52` (code), `1fba050` (documentation); Phase 5.2 commits follow on the same branch and are merged into `main` |
| Phase 5.1 commits | 24 (from `50d695e` to `1fba050`) |
| Files | 168 files changed, 5934 insertions(+), 142 deletions(-) |
| Pushed / merged / tagged | no / no / no release tag |

Commits: `5000d51`, `93be5cf`, `97c7a6e`, `37159fc`, `12c1c5e`, `33409b8`, `5796f32`, `b950202`, `64e7221`, `2ee0ada`, `e41fe12`, `0c65334`, `b54c856`, `5f46e8e`, `7fc4a84`, `043dc84`, `a2be382`, `b043a5f`, `d6e13ac`, `19a8f9f`, `b52b0ba`, `8101b52`, `1fba050`.

## 56. Phase 6 software handoff requirements

Phase 6 must not start until the owner accepts this outcome or approves an alternative. The handoff ([PHASE6_SOFTWARE_HANDOFF.md](../hardware/PHASE6_SOFTWARE_HANDOFF.md)) lists:
- the device API contract;
- pairing;
- what the server does with each reading;
- the command lifecycle and its honest wording;
- the low-voltage dummy-load first rule;
- the tests to rerun after any server change.

The software must never be connected to real gas equipment without professional supervision.
