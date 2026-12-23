# Jaagruthi Kaavalu: master software requirements traceability

Phase 5.1 (SW-03). This document traces each original requirement and each phase requirement to its implementation, the evidence for it, and its status **on the final Phase 5.1 code**. It was built from the phase reports, the code and the test suites. It was not copied from earlier claims: where a report's claim and the code disagreed, the code was checked and the difference is noted.

**Status vocabulary**

| Status | Meaning |
|---|---|
| **Verified** | Implemented, and an automated test or recorded run on the final code exercises it. |
| **Verified (isolated)** | Verified on isolated test databases (`jk_test`, `jk_e2e`, `jk45_*`, `jk_tt_*`), but **not adopted** on the owner's `jk_dev`. |
| **Implemented, not verifiable here** | The code exists and is tested with mocks, but the real external service or hardware was not available (Web Push delivery, email, Supabase, OAuth, ESP32, valve). |
| **Partial** | Part of the requirement is met; the missing part is stated. |
| **Owner action** | Needs the owner's approval or a human (native speakers, jk_dev adoption, credentials). |
| **Out of software scope** | Hardware, field or certification work (Phase 6 and later). |

Evidence paths are relative to the repository root. "e2e g1–g4" refers to the four production browser groups in README; "e2e-tenancy" is `npm run test:e2e:tenancy` (browser suite in database tenancy mode, added in Phase 5.1).

---

## 1. Original application architecture

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| Mobile-first PWA | Next.js App Router, manifest, service worker `public/sw.js` (shell v4, trilingual offline guide) | `phase5.spec.ts` "service worker v4…", a11y-responsive sweeps 320–1440 px | Verified (install prompt only checked for presence; real phone install not tested) |
| Next.js, React, TypeScript, Tailwind | Next 15.5, React 19.3, TS strict, Tailwind | `npm run build`, `tsc`, lint | Verified |
| PostgreSQL | postgres.js; migrations `supabase/migrations/*`, household schema `supabase/tenant/*` | all integration suites | Verified |
| Optional Supabase compatibility | `AUTH_MODE=supabase` path kept; grants written Supabase-safe (Phase 2) | code review only | Implemented, not verifiable here (no Supabase project used) |
| Secure authentication | local auth: scrypt hashes, verification and reset tokens hashed, enumeration-safe responses, rate limits, known-device cookie (Phase 5.1) | `auth-hardening.spec.ts`, `auth-runtime.spec.ts`, `services.test.ts` | Verified |
| Server-side revocable sessions | `sessions` table, hashed ids, logout and password-change revocation | `household-security.spec.ts` "changing the password signs out other sessions", auth-hardening "session cookie after logout" | Verified |
| Role-based authorization | three roles; page, route, service and SQL guards; route-guard test over every API route | `route-guards.test.ts`, `household-security.spec.ts`, `phase4-system.spec.ts` HTTP boundary | Verified |
| Separate PostgreSQL database per household | `TENANCY_MODE=database`: control plane + one database per household (`src/lib/server/tenancy/*`) | `tests/tenancy/*` (isolation, database-mode, maintenance, platform, backup), e2e-tenancy 5/5 | **Verified (isolated)**; `jk_dev` runs in shared mode, adoption is an owner action |
| Secure central control plane | registry, encrypted credentials (AES-GCM, key ring), provisioning jobs, non-superuser owner `jk_owner` | `isolation.test.ts`, `credentials.test.ts` | Verified (isolated) |
| ESP32-compatible backend | device API: telemetry, events, commands, acknowledgement; bearer device credentials; pairing | `flows.spec.ts` "device API over HTTP", `npm run test:fw` (firmware parity) | Verified against the API contract; **no real ESP32 used** |
| Physical and virtual devices | `devices.kind`, virtual practice device, simulation engine | flows, phase5 practice tests, analytics practice separation | Verified |
| Hourly telemetry aggregation | migration 0011, incremental worker, backfill, hybrid reads | `phase4-rollups.test.ts`, maintenance tests, benchmarks | Verified (not run on `jk_dev`) |
| Notification infrastructure | in-app always; Web Push with VAPID, bounded retries, preference checks, SSRF-safe endpoint allow-list | `phase5-safety.test.ts` (mocked sender), database-mode retry test (Phase 5.1) | Implemented, not verifiable here for real delivery (no VAPID keys; sender mocked) |
| Existing ML and research components | `ml/`, research export with consent and pseudonymisation | `npm run test:py`, research privacy tests | Verified (simulated data only) |

## 2. Application roles

| Requirement | Evidence | Status |
|---|---|---|
| Normal household member | member pages Home, Alerts, History, Help, Profile; no management area | `flows.spec.ts` "family member…", `household-security.spec.ts` "member A1 cannot…" | Verified |
| Household administrator | `/app/manage/*`: overview, family, device, analytics, activity, reports | phase3-analytics, phase3-1-layout, household-security | Verified |
| System administrator | `/system/*`, database-sourced role, audited denials, aggregate-only data | `phase4-system.spec.ts`, platform tests | Verified |

## 3. Household requirements

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| Maximum three family seats | database trigger + service check; seats counted with pending invitations | `flows.spec.ts` "all 3 family seats taken…", Phase 2 integration tests | Verified |
| Exactly one administrator for an active household | unique partial index + transfer function | household-security "administrator transfer … leaves exactly one administrator" | Verified |
| Administrator may optionally occupy a seat | `occupies_seat`, `/api/household/seat` | Phase 2 integration tests | Verified |
| One identity as administrator and participant | dual role | Phase 2 tests | Verified |
| Pending invitations reserve seats | seat count includes pending | flows "2 members + 1 pending invitation" | Verified |
| Limits enforced by backend and database | triggers and RLS, not only UI | direct SQL tests (Phase 2) | Verified |
| Every household gets a real separate database in database mode | provisioning job creates a `jk_t_…` database (`jk_tt_…` in tests), roles, schema | e2e-tenancy test 1 (UI registration → worker → schema 2, identity row), test 2 (three databases, refused cross-connections) | Verified (isolated) |

## 4. UI/UX requirements

| Requirement | Evidence | Status |
|---|---|---|
| Original logo, Kannada and English branding | `src/components/branding`, every screenshot | Verified (visual) |
| Cream background, forest-green theme, no neon or heavy gradients | design tokens; `python scripts/contrast.py` | Verified |
| Simple normal-user interface | Phase 5 home: one headline status, emergency actions, readiness | phase5 "home…" test; screenshots `final-software/10-*` | Verified |
| Meaningful household administrator graphs | analytics: raw ADC lines with gaps and thresholds, coverage, incidents, acknowledgement times | phase3-analytics "analytics content…" | Verified |
| Meaningful system administrator graphs | fleet status, coverage, incidents, firmware inventory | phase4-system | Verified |
| Interactive page-specific tutorials | 12 household tours + 8 platform tours, 3 languages | `phase4-5-tutorials.spec.ts` (all 8 platform tours), phase5 tours, a11y | Verified (no manual screen-reader pass) |
| English, Kannada and Hindi | `src/messages/{en,kn,hi}.json`, parity tests | `i18n.test.ts`, 3-language e2e sweeps | **Partial**: complete and tested for parity and layout; **native-speaker review not done** (owner action) |
| Mobile-first, desktop and tablet | responsive sweeps 320–1440 px + landscape + larger text | a11y-responsive, phase3-1-layout, phase4-system, phase5 | Verified |
| Accessible emergency interfaces | axe, focus management, no infinite animation, reduced motion | phase5 "genuine emergency…" | Verified by automation; **not a full WCAG claim** (no manual audit) |

## 5. Technology cost

| Requirement | Evidence | Status |
|---|---|---|
| No mandatory paid services | PostgreSQL, Node, local mailbox, optional Web Push (free browser services), no SMS/email/AI/analytics providers | `docs/setup/FREE_TIER_AND_COST_AUDIT.md`; `package.json` | Verified |
| Optional services clearly separated | Push and email optional; in-app alerts never depend on them | notification state page, setup guides | Verified |
| No claim of unlimited free capacity | reports state measured limits (pool ceiling, ~64 household connections per server) | Phase 4.5 report §79 | Verified |

---

## 6. Phase-by-phase requirements

### Phase 1 / 1.1: premium UI and stabilisation

| Requirement | Evidence | Status |
|---|---|---|
| Repository restructure, branding, design system | Phase 1 report §3–§11 | Verified |
| Redesigned screens, navigation, tours | e2e g1–g2 | Verified |
| Runtime error after login fixed | `test:e2e:dev` (cold development) | Verified |
| Offline page | Phase 1.1 English-only; **trilingual since Phase 5** | phase5 offline tests | Verified |

### Phase 2: authentication, households, security

| Requirement | Evidence | Status |
|---|---|---|
| Server-side sessions, rate limits, redirect hardening | auth-hardening, auth-runtime | Verified |
| Invitation lifecycle, seats, transfer by acceptance, archiving | household-security, flows | Verified |
| Audit logging | audit tests | Verified |
| Targeted sign-in lockout of a known email (risk) | **Closed in Phase 5.1**: known-device cookie bucket (`services.test.ts`, `auth-hardening.spec.ts`) | Verified |
| MFA for administrators | not implemented | Out of current scope (recorded risk) |
| Account deletion / deactivation | not implemented; archiving is the reversible operation | Not implemented (recorded) |

### Phase 3 / 3.1: household analytics and print

| Requirement | Evidence | Status |
|---|---|---|
| Analytics overview, sensor charts, coverage, alerts, acknowledgement, notifications, commands, insights | phase3-analytics, analytics unit and integration tests | Verified |
| A4 report in three languages | `final-software/50-household-report-7d-{en,kn,hi}.pdf` (Phase 5.1), Phase 3.1 PDFs | Verified (visually inspected PDFs) |
| CSV exports: private, formula-safe, bounded | phase3-analytics CSV test | Verified |
| 30-day performance at the firmware rate | solved by Phase 4 rollups (hybrid 30-day median 100.8 ms on 1,036,800 readings, Phase 4.5 benchmark) | Verified (recorded benchmark) |

### Phase 4: platform administration and least privilege

| Requirement | Evidence | Status |
|---|---|---|
| P4-02 system admin authority | route-guard, HTTP and SQL tests | Verified |
| P4-03 least-privilege roles | role tests, suites on restricted logins | Verified (isolated); **not adopted on `jk_dev`** (owner action) |
| P4-04–P4-09 aggregation, backfill, consistency, benchmarks | rollup tests and benchmark | Verified |
| P4-10–P4-24 platform console, households, fleet, connectivity, incidents, notifications, firmware, provisioning, activity, health, retention, research, reports, insights | phase4-system, platform tests | Verified (Web Push monitoring without live push) |
| P4-25 physical tenancy | delivered in Phase 4.5 | Verified (isolated) |
| P4-26 platform tutorials (7 of 8 not run end to end in Phase 4) | **All 8 run end to end since Phase 4.5** (`phase4-5-tutorials.spec.ts`) | Verified |
| P4-27 languages and accessibility | parity, axe | Partial (native review, manual screen reader) |
| Fleet coverage ignores the partial first hour after pairing | unchanged | Known limitation (documented; figures labelled with their definition) |
| SECURITY DEFINER functions owned by the superuser | `jk_owner` adoption (Phase 4.5) tested on test databases | Verified (isolated); `jk_dev` still has 27 superuser-owned definer functions (read-only check, Phase 5.1) → owner action |

### Phase 4.5: database per household

| Requirement | Evidence | Status |
|---|---|---|
| Control plane, registry, provisioning queue, provisioner without superuser | `isolation.test.ts`, `maintenance.test.ts` | Verified (isolated) |
| Tenant router: membership-checked, fail closed, no fallback to the shared database | database-mode tests "not a member…403, no fallback", "not ready … 503", e2e-tenancy | Verified |
| Per-household credentials, encrypted, rotation, key re-wrap | `credentials.test.ts` | Verified |
| Household features on household databases (telemetry, alerts, commands, analytics, simulation, offline sweep) | `database-mode.test.ts` (15 tests in Phase 5.1) | Verified |
| Platform intelligence from synchronised projections | `platform.test.ts`, benchmark D | Verified |
| Backup, verified restore, replace one household | `backup-legacy.test.ts`; Phase 5.1 restore safety test (scenario I) | Verified (isolated) |
| Legacy migration utility (shared → per-household) | `backup-legacy.test.ts` "discover → … → rollback" | Verified (isolated); **not run on `jk_dev`** |
| Failure isolation | **Defect found in Phase 5.1**: SQLSTATE 55000 escaped as a raw error → fixed `37159fc`, test added | Verified |
| Browser test in database mode (Phase 4.5 gap) | **Closed in Phase 5.1**: e2e-tenancy 5 tests | Verified |
| Household pages in database mode when the database is not ready / needs upgrade | **Defect found in Phase 5.1** (server exception on onboarding, 500 on print) → `HouseholdDataState` (`5000d51`, `93be5cf`) | Verified |
| Phase 4.5 report complete | 23 placeholders filled from recorded data in Phase 5.1 (`5796f32`); unrecorded results marked "not recorded" | Done |
| Adoption on `jk_dev` | runbook `docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md` | **Owner action (acceptance blocker)** |

### Phase 5: intelligent household safety (P5-01 … P5-25)

| Task | Implementation (main files) | Evidence | Status |
|---|---|---|---|
| P5-01 Baseline audit and Git preparation | carry-over commit `f3e7a37`, baseline 360/360, e2e 71 | Phase 5 report §2–§4 | Verified |
| P5-02 Intelligent normal-user dashboard | `src/app/app/page.tsx`, `StatusHero`, readiness, next steps | phase5 "home…" + axe | Verified |
| P5-03 Real-time monitoring experience | `StatusProvider` 4 s polling, freshness facts, offline handling | phase5 home, scenario H test (Phase 5.1) | Verified (polling, not push: up to ~4 s delay) |
| P5-04 Explainable status engine | `src/lib/domain/household-status.ts`, `status.ts` (Phase 5.1: needs a recent valid gas reading for physical devices) | `phase5-domain.test.ts`, `status.test.ts`, phase5 stale-reading test | Verified |
| P5-05 Emergency alert interface | emergency overlay, leave-first, no looping animation | phase5 "genuine emergency…", "streamed rendering never shows a duplicate…" | Verified |
| P5-06 Gas shut-off request experience | `src/lib/domain/command.ts`, command stages, honest wording | phase5 "shut-off while offline…", e2e-tenancy test 4 ("does not prove the gas is physically off") | Verified (no real valve) |
| P5-07 Emergency assistance and guided steps | help page, sources, 1906/112/101/108 | phase5 "help…" | Verified (guidance not reviewed by an authority) |
| P5-08 Family emergency coordination | `services/incidents.ts`, `incident_responses` | phase5 "genuine emergency… family responses recorded", database-mode Phase 5 test | Verified |
| P5-09 Notification infrastructure | `services/notifications.ts`, retry script | `phase5-safety.test.ts`, database-mode retry test, `vapid-local.test.ts` (VAPID signing and payload encryption against a local stand-in) | Implemented; real delivery by a push service not verifiable here |
| P5-10 In-app notification centre | alerts centre | phase5 "alerts centre…" | Verified |
| P5-11 Notification preferences and readiness | categories, critical cannot be disabled | phase5 "notification category preferences persist…" | Verified |
| P5-12 Incident history and timelines | history, incident detail | phase5 "history…", "alerts centre … recorded timeline" | Verified |
| P5-13 Household safety activity summary | admin overview counts without individual responses | phase5 "administrator overview…" | Verified |
| P5-14 Rule-based recommendations | `recommendations.ts` | domain unit tests | Verified |
| P5-15 Practice scenarios | practice page, guided scenario, interruption by real incident | phase5 "practice…" | Verified |
| P5-16 Preparedness checklist | `preparedness.ts`, persisted | phase5 "help … checklist persists" | Verified |
| P5-17 Multilingual offline assistance | offline page en/kn/hi, precached | phase5 SW test | Verified |
| P5-18 PWA installation and mobile | install guidance, SW v4 | phase5 profile test | Partial (real install on a phone not tested) |
| P5-19 Accessibility and elderly-friendly | larger text, reduced motion, 48 px targets | axe sweeps | Verified by automation (no usability study) |
| P5-20 Profile, security and privacy | profile page, sessions, push facts | phase5 "profile…" | Verified |
| P5-21 Page-specific tutorials | household tours | phase5, tutorials spec | Verified |
| P5-22 Household administrator integration | readiness and coordination on admin overview | phase5 admin test | Verified |
| P5-23 System administrator integration | platform readiness totals, small counts hidden | phase5 system admin test | Verified |
| P5-24 Performance, security, reliability testing | benchmark (`phase5-household-benchmark.json`), security tests | Phase 5 report §43–§45 | Verified (single machine) |
| P5-25 Documentation, Git, final verification | Phase 5 report, `a6562cc` | final runs 50d695e | Verified |

---

## 7. Phase 5.1 tasks (SW-01 … SW-35)

The per-task status with evidence is in the master report, §4 and the owner acceptance package. Summary of what Phase 5.1 **changed in code**:

| Commit | Change | Requirement |
|---|---|---|
| `5000d51` | household pages work in database mode (preparing / upgrade / unavailable state instead of a server exception); browser suite in database mode; known-device sign-in cookie | SW-06, SW-07, SW-04, SW-10 |
| `93be5cf` | print layout and page show the household-data state instead of a 500 | SW-20, SW-07 |
| `97c7a6e` | push retries tested per household database | SW-14 |
| `37159fc` | router maps every connection-class failure to `TENANT_UNAVAILABLE` (defect: 55000 escaped raw) | SW-07, SW-27 |
| `12c1c5e` | Content-Security-Policy; Zod jitless (no eval probe) | SW-27 |
| `33409b8` | final-software screenshots and A4 PDFs | SW-34, SW-20 |
| `5796f32` | Phase 4.5 report completed from recorded data | SW-02, SW-34 |
| `b950202` | final documentation set (this matrix, security audit, architecture, database, setup, runbook, Phase 6 handoff) | SW-34, SW-33 |
| `64e7221` | acceptance tests: scenario H (network lost and restored), E-7 (failed shut-off shown honestly), I (restoring an older backup revives no removed member and no expired command) | SW-32, SW-11, SW-09 |
| `2ee0ada` | household benchmark on the final code and an A/B against the Phase 5 code | SW-30 |
| `e41fe12` | branded, translated not-found and root error pages (were the framework default); no-data summary values no longer break mid-word | SW-24, SW-23 |
| `0c65334` | screenshots: open tutorial, empty states, not-found, household creation, platform A4 PDF | SW-34, SW-25 |
| `b54c856` | tutorial lifecycle test for all 26 tours; scenario E-6 (failed push shown as not delivered); G-11 (household databases on system health) | SW-26, SW-14, SW-16 |
| `5f46e8e` | household database pools wait (bounded) for a free slot instead of refusing at once (defect: 9 of 25 concurrent status requests refused) | SW-07, SW-30 |
| `7fc4a84` | a physical device whose valid gas readings are old is "Monitoring unavailable", not "Monitoring active" | SW-11, SW-09 |
| `043dc84` | "call only from outside" note beside every set of call buttons; platform report states the actual tenancy mode | SW-11, SW-16 |
| `a2be382` | tests: stale gas readings, call buttons in three languages, identical report figures across languages, tenancy text, cron route fails closed, local VAPID signing and encryption; phone tutorial test split | SW-32, SW-14, SW-26 |
| `b043a5f` | tests: "being set up" and "upgrade required" states never show "Monitoring active" | SW-07 |

## 8. Requirements that are not met by software alone

| Item | Why | Owner of next step |
|---|---|---|
| `jk_dev` adoption (Phase 2–5 migrations, restricted logins, control plane, per-household databases) | changes real development data and privileges; needs explicit approval | Owner, with `FINAL_DATABASE_ADOPTION_RUNBOOK.md` |
| Native-speaker review of Kannada and Hindi | cannot be fabricated | Owner / native speakers |
| Real Web Push delivery, email, Supabase, Google sign-in | external services, keys and authorisation | Owner |
| ESP32, sensors, relay or valve, real gas | hardware, out of software scope | Phase 6 (see `docs/hardware/PHASE6_SOFTWARE_HANDOFF.md`) |
| Manual screen-reader test, usability study with elderly users | human testing | Owner / evaluators |
| Authority review of emergency guidance | external review | Owner |
