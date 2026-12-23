# Final software acceptance checklist (Phase 5.1, SW-32)

Scenarios A–J from the Phase 5.1 prompt, with one recorded result per step. Every step is mapped to the automated test that exercises it, on the real application:
- a production build (`next start`), or a development server for the cold-development suite;
- real PostgreSQL;
- fictional identities;
- isolated databases (`jk_e2e`, `jk_test`, `jk45_*`, `jk_tt_*`);
- virtual devices, or devices simulated over the real device HTTP API.

No step used `jk_dev`, real hardware, real gas, real emergency numbers or real external recipients.

**Result vocabulary**

| Result | Meaning |
|---|---|
| **Pass** | the named tests passed in their most recent run (see [FINAL_SOFTWARE_TEST_MATRIX.md](FINAL_SOFTWARE_TEST_MATRIX.md)): Vitest on `3449b53`; cold-development and database-mode browser suites on `8101b52`; the production browser suite on `b043a5f`. **The production browser suite was not re-run on later code; on the owner's instruction (16 December 2026) it is left to the owner's manual acceptance** |
| **Pass (isolated)** | as Pass, on throwaway databases in database tenancy mode; not adopted on `jk_dev` |
| **Partial** | part of the step is checked; the missing part is stated |
| **Not run** | not exercised; the reason is stated |
| **Owner / external** | needs a human, a real device or an external service |

Test file abbreviations:

| Abbreviation | Test file or command |
|---|---|
| flows | `tests/e2e/flows.spec.ts` |
| hs | `tests/e2e/household-security.spec.ts` |
| p2ui | `tests/e2e/phase2-ui.spec.ts` |
| p3 | `tests/e2e/phase3-analytics.spec.ts` |
| p31 | `tests/e2e/phase3-1-layout.spec.ts` |
| p4 | `tests/e2e/phase4-system.spec.ts` |
| tut | `tests/e2e/phase4-5-tutorials.spec.ts` |
| p5 | `tests/e2e/phase5.spec.ts` |
| auth | `tests/e2e/auth-runtime.spec.ts` |
| a11y | `tests/e2e/a11y-responsive.spec.ts` |
| tenancy-e2e | `tests/e2e-tenancy/database-mode.spec.ts` (`npm run test:e2e:tenancy`) |
| dbmode | `tests/tenancy/database-mode.test.ts` |
| maint | `tests/tenancy/maintenance.test.ts` |
| backup | `tests/tenancy/backup-legacy.test.ts` |
| iso | `tests/tenancy/isolation.test.ts` |
| ph2 | `tests/integration/phase2-household.test.ts` |
| roll | `tests/integration/phase4-rollups.test.ts` |
| safety | `tests/integration/phase5-safety.test.ts` |

## Scenario A: new household

| # | Step | Evidence | Result |
|---|---|---|---|
| A-1 | Register a new account | flows "new household: register, verify by local mailbox…"; auth "register, verify, forgot and reset password…"; tenancy-e2e "register and create a household…" (UI registration) | Pass |
| A-2 | Verify the account | flows (link read from the local development mailbox) | Pass (local mailbox; real email delivery is external) |
| A-3 | Sign in | flows; auth "session persists across reloads…" | Pass |
| A-4 | Create a household | flows; tenancy-e2e test 1 | Pass |
| A-5 | Provision its separate PostgreSQL database | tenancy-e2e test 1 (the operator worker creates `jk_tt_…`); maint "household creation registers the tenant and queues ONE provisioning job…" | Pass (isolated) |
| A-6 | Confirm tenant readiness | tenancy-e2e test 1: an honest "being set up" state until the database is ready, then onboarding continues | Pass (isolated) |
| A-7 | Open the household dashboard | tenancy-e2e test 1; flows | Pass |
| A-8 | Verify the database identity | tenancy-e2e test 1 (identity row in the household database matches the registry); iso (identity CHECK) | Pass (isolated) |
| A-9 | Verify administrator authority | flows (the creator invites); hs "member A1 cannot use administrator… functions"; ph2 "scenario C: a second administrator is impossible" | Pass |

## Scenario B: family management

| # | Step | Evidence | Result |
|---|---|---|---|
| B-1 | Invite family members | flows; p2ui "revoke an invitation, invite someone, renew the link" | Pass |
| B-2 | Accept invitations | hs "invitations: expired, revoked, replayed and wrong-recipient acceptance all fail" (includes one valid acceptance); ph2 "final-seat race…" | Pass |
| B-3 | Fill the available family seats | flows "household admin: all 3 family seats taken (2 members + 1 pending invitation)…"; ph2 "scenario A" | Pass |
| B-4 | Excess membership is rejected | flows (another invite blocked); ph2 "a fourth member is rejected"; database trigger `enforce_member_cap` | Pass |
| B-5 | Administrator seat occupancy | ph2 "scenario B: an administrator who also uses a seat leaves room for two members"; hs (seat change refused to others) | Pass |
| B-6 | Transfer administrator authority | hs "administrator transfer needs a fresh password, the member's acceptance, and leaves exactly one administrator"; p2ui transfer UI; ph2 transfer races | Pass |
| B-7 | Remove a member | hs "a removed member loses access on their existing session immediately" | Pass |
| B-8 | Removed member's access is denied | same test, plus dbmode scenario I (a restored backup does not revive the removed member) | Pass |

## Scenario C: multi-household isolation

| # | Step | Evidence | Result |
|---|---|---|---|
| C-1 | Create three households | tenancy-e2e "three households get three separate databases…" | Pass (isolated) |
| C-2 | Provision separate databases | same test (three `jk_tt_…` databases, all `ready`) | Pass (isolated) |
| C-3 | Register fictional devices | tenancy-e2e "a physical-type device: pairing, telemetry and an alert land in the household's own database only" | Pass (isolated) |
| C-4 | Separate simulated telemetry | same test; dbmode telemetry tests | Pass (isolated) |
| C-5 | Household dashboards | tenancy-e2e tests 4 and 5; database-mode household pages | Pass (isolated) |
| C-6 | Unauthorized cross-household API access | hs "administrator A cannot read, change or remove anything in household B by changing ids"; tenancy-e2e test 4 (household B gets 404 for A's incident and cannot respond) | Pass |
| C-7 | Unauthorized database connection | tenancy-e2e test 2 (each household login is refused on the other databases and on the control plane); iso | Pass (isolated) |
| C-8 | All access correctly isolated | the above, plus dbmode "not a member… 403, no fallback" and the concurrent-burst failure-isolation test | Pass (isolated) |

## Scenario D: virtual device monitoring

| # | Step | Evidence | Result |
|---|---|---|---|
| D-1 | Register a virtual device | flows "Use a virtual device" | Pass |
| D-2 | Pair it with the correct household | flows; flows "device API over HTTP: auth, pairing…" (physical-type over HTTP) | Pass |
| D-3 | Normal simulated readings | flows (device API batch ingestion); p5 practice | Pass |
| D-4 | Verify freshness | flows ("an idle virtual device is never 'fine'": Monitoring unavailable); p5 home "separate freshness facts" | Pass |
| D-5 | Simulated warning | flows "practice emergency: warning overlay…" | Pass |
| D-6 | Incident creation | same; p5 practice | Pass |
| D-7 | In-app alert | same (overlay); p5 "alerts centre…" | Pass |
| D-8 | Incident history | p5 "history…", "alerts centre… recorded timeline" | Pass |
| D-9 | Command simulation | flows ("Simulation: virtual valve closed.") | Pass |
| D-10 | Practice provenance | p5 "a genuine incident takes precedence over a practice incident"; p3 "practice separation" | Pass |

## Scenario E: emergency coordination

| # | Step | Evidence | Result |
|---|---|---|---|
| E-1 | Synthetic urgent incident | p5 "genuine emergency…"; tenancy-e2e test 4 | Pass |
| E-2 | Emergency interface | same: leave-first, no looping animation, axe | Pass |
| E-3 | Acknowledge from an authorised member | p5 "honest 'seen'"; hs (other household cannot acknowledge) | Pass |
| E-4 | Self-reported family response | p5 "family responses recorded"; tenancy-e2e test 4 (response stored only in the household database) | Pass |
| E-5 | Household summaries | p5 "administrator overview shows readiness counts and coordination without individual responses"; p5 system-administrator totals | Pass |
| E-6 | Simulated notification failure | p5 "a push notification that failed is shown on the incident as not delivered, never as accepted" (Phase 5.1); safety (mocked push sender: failure, bounded retries, disallowed endpoints never contacted); dbmode push-retry test (a failing household database does not block the others) | Pass (browser part last run on `b043a5f`; Vitest parts on `3449b53`) |
| E-7 | Simulated command failure | p5 "a shut-off the device reports as failed is shown as failed, with no claim that the gas is off" (added in Phase 5.1); p5 "shut-off while offline: honestly not sent, nothing queued" | Pass |
| E-8 | The UI never claims physical closure | the E-7 tests; tenancy-e2e test 4 ("A device report does not prove the gas is physically off.", no "verified") | Pass |

## Scenario F: household administration

| # | Step | Evidence | Result |
|---|---|---|---|
| F-1 | Overview | p31 "all six management sections in three languages…"; p5 administrator overview | Pass |
| F-2 | Family | p31; p2ui | Pass |
| F-3 | Device | p31; p31 "device status: offline device is not presented as monitoring…" | Pass |
| F-4 | Analytics | p3 "analytics content: raw ADC, gaps, practice separation…" | Pass |
| F-5 | Activity | p31; p3 (activity log excludes another household's actions) | Pass |
| F-6 | Generate a report | p31 "A4 print document…", "one report, one snapshot…"; A4 PDFs in `screenshots/final-software/50-*` | Pass |
| F-7 | Export CSV | p3 "CSV exports: private download, household-scoped, formula-safe, bounded" | Pass |
| F-8 | Every value against fixture records | p3 "analytics API… honest figures" asserts the API figures against the fixture (incident totals, notification reasons, coverage reason); p31 "one report, one snapshot" asserts the screen report equals the A4 document; roll and maint check aggregates against raw readings | **Partial**: the figures are checked against fixture records and the raw-data reference path, but not every value on every page individually |

## Scenario G: system administration

| # | Step | Evidence | Result |
|---|---|---|---|
| G-1 | Sign in as system administrator | p4; tut | Pass |
| G-2 | Platform overview | p4 "platform pages fit phone and desktop in three languages… never show household names or emails" | Pass |
| G-3 | Household registry | p4 "…household drill-down…" | Pass |
| G-4 | Device fleet | p4 "…device actions…" | Pass |
| G-5 | Analytics | p4 platform pages sweep | Pass |
| G-6 | Notification infrastructure | p4 platform pages sweep | Pass (without live push) |
| G-7 | Research | p4; research consent and pseudonymisation integration tests | Pass |
| G-8 | Audit activity | p4 "CSV exports are… audited" (audit rows checked) | Pass |
| G-9 | Reports | p4 "…the A4 platform report prints full width"; `screenshots/final-software/51-platform-report-7d-en.pdf` | Pass |
| G-10 | System health | p4 platform pages sweep | Pass |
| G-11 | Tenant infrastructure | tenancy-e2e "system health shows the household databases in database mode…" (added in Phase 5.1) | Pass (`8101b52`, database-mode browser run; the exact-heading locator from `d6e13ac`) |
| G-12 | Privacy boundaries | p4 (no household names or emails; members and administrators refused at the HTTP boundary); p5 "system administrator: platform readiness totals only, small counts hidden" | Pass |

## Scenario H: offline and recovery

| # | Step | Evidence | Result |
|---|---|---|---|
| H-1 | Installable application | a11y "PWA manifest and icons"; p5 "service worker v4…" | Pass (installing on a real phone is an owner check) |
| H-2 | Disable the network | p5 "network lost and restored…" (Playwright offline mode) | Pass |
| H-3 | Offline guidance | p5 "service worker v4: trilingual offline guide…"; a11y "offline fallback shows the leak safety steps" | Pass |
| H-4 | Switch offline languages | p5 "help: … offline guide in three languages" | Pass |
| H-5 | Attempt an unavailable operation safely | p5 "shut-off while offline: honestly not sent, nothing queued" | Pass |
| H-6 | No false success | same; "network lost and restored" (no monitoring claim while offline) | Pass |
| H-7 | Restore connectivity | p5 "network lost and restored…" | Pass |
| H-8 | Monitoring refresh | same (a fresh 200 status response clears the offline state) | Pass |
| H-9 | Session behaviour | same (the same session still belongs to the member) | Pass |

## Scenario I: maintenance and database recovery

| # | Step | Evidence | Result |
|---|---|---|---|
| I-1 | Pending rollup work | roll; maint "per-household hourly rollups…" | Pass |
| I-2 | Run maintenance | maint (the worker runs per household database) | Pass (isolated) |
| I-3 | Summary correctness | roll "summarises one hour exactly…", randomised multi-day equivalence; maint "Phase 4 equivalence…" | Pass |
| I-4 | Interrupt a worker | roll "an interrupted batch rolls back completely and is retried"; maint "provisioning… recovers from an interrupted run", "job leases: an abandoned job is reclaimed…" | Pass |
| I-5 | Restart it | same | Pass |
| I-6 | Verify recovery | same | Pass |
| I-7 | Back up a fictional tenant | backup "backs up as the owner role, verifies in a scratch database, rejects tampering, and replaces one household" | Pass (isolated) |
| I-8 | Restore into an isolated database | same (scratch-database verification) | Pass (isolated) |
| I-9 | Verify its data | same | Pass (isolated) |
| I-10 | Stale membership and commands do not become active | dbmode "scenario I: restoring an older household backup revives neither a removed member nor an expired shut-off command" (added in Phase 5.1) | Pass (isolated) |

## Scenario J: multilingual journey (English, Kannada, Hindi)

| Area | Evidence | Result |
|---|---|---|
| Normal-user workflow | flows (Hindi family member); p5 responsive sweep in Kannada and Hindi; a11y Kannada and Hindi | Pass |
| Administrator workflow | p2ui and p31 (all management sections in three languages) | Pass |
| Charts and reports | p3 dashboards in three languages; A4 PDFs in en/kn/hi (`final-software/50-*`) | Pass |
| Emergency guidance | p5 help and offline guide in three languages; screenshots `final-software/2*` | Pass (wording **not reviewed by native speakers**) |
| Tutorials | tut: every platform, engineering and household tour on a phone in Kannada and Hindi with reduced motion (household and engineering tours added in Phase 5.1) | Partial: the full tour suite last ran on `b043a5f` (1 phone Kannada tour failed: D18, device picker widened the page; fixed in `b52b0ba`); the 4 affected phone tours then passed 12/12 in 3 consecutive runs; the full suite was not re-run on the final code (owner manual acceptance) |
| System administrator | p4 platform pages in three languages | Pass |
| Not-found page | p5 "unknown addresses…" in three languages (Phase 5.1) | Pass |
| Native-speaker review | none | **Owner / external** (not claimed) |

Screenshots: `docs/reports/screenshots/final-software/` (all three roles, three languages, emergency, database-mode states, tutorials, empty and error states, A4 PDFs). Logs: the final regression logs are summarised in the test matrix.

## Summary

| Scenario | Steps | Pass / Pass (isolated) | Partial | Not run |
|---|---:|---:|---:|---:|
| A | 9 | 9 | 0 | 0 |
| B | 8 | 8 | 0 | 0 |
| C | 8 | 8 | 0 | 0 |
| D | 10 | 10 | 0 | 0 |
| E | 8 | 8 | 0 | 0 |
| F | 8 | 7 | 1 (F-8) | 0 |
| G | 12 | 12 | 0 | 0 |
| H | 9 | 9 | 0 | 0 |
| I | 10 | 10 | 0 | 0 |
| J | 8 areas | 6 | 1 (tutorials, see J) | 0 (native-speaker review is an owner action) |
