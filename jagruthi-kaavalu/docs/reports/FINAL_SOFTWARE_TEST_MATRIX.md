# Final software test matrix (Phase 5.1, closed in Phase 5.2)

Status on 16 December 2026. Every result below names the commit it ran on. Nothing is reported as passed that did not run. On the owner's instruction (16 December 2026), automated regression stopped after the groups below; the remaining suites are **not executed** and are left to the owner's manual acceptance.

Commits: `8101b52` is the Phase 5.1 code with the mobile device-picker fix (`b52b0ba`). `3449b53` adds the Phase 5.2 application changes (upgrade-required message, `dev:all`, test-environment isolation, the access-revoked layout state). `488cc82` and `2bd2a6f` change only a test cleanup timeout and the benchmark script.

Machine: 13th Gen Intel Core i5-1345U, 12 logical cores, about 17 GB RAM (1–4 GB free during these runs), Windows 11, Node 24.20.0, PostgreSQL 16.16. Test databases only: `jk_test`, `jk_e2e`, `jk_upgrade`, `jk_outdated`, `jk45_*`, `jk_tt_*`, `jk_tr_*`. The test runners use `loadTestEnv()` and never reach `jk_dev`.

## Final results

| Suite | Command | Passed | Failed | Skipped / not run | Result | Commit |
|---|---|---:|---:|---:|---|---|
| Lint | `npm run lint` | — | 0 | — | **Pass** | `3449b53` |
| Typecheck | `npm run typecheck` | — | 0 | — | **Pass** | `3449b53` |
| Production build | `npm run build` | — | — | — | **Not executed** on Phase 5.2 code (stopped by the owner). On `8101b52` the build worker crashed with Windows status `0xC0000142` under low memory (environment, not a compile error; `Compiled successfully` was printed first) | — |
| Unit, integration, tenancy | `npx vitest run` | 417 | 0 | 0 | **417/417 tests passed**; one file reported an `afterAll` cleanup timeout (10 s default) after its test passed; fixed in `488cc82` (bounded 60 s), that file re-run alone: 1/1 | `3449b53` |
| New Phase 5.2 regression tests | `registration-outdated-schema`, `test-env-isolation`, `household-layout-problem` | 7 | 0 | 0 | **Pass** (the registration test fails with the original 403 when the fix is removed) | `3449b53`/`488cc82` |
| Production browser (all of `tests/e2e`) | `npx playwright test --workers=1` | — | — | all | **Not executed** on Phase 5.1/5.2 final code (no production build; stopped by the owner). Last full run: `b043a5f`, 117 passed, 1 failed (phone Kannada tutorial, root cause fixed in `b52b0ba`), 14 skipped; the 4 affected phone tutorial tests passed 12/12 (3 consecutive runs) on the fixed build | — |
| Browser in database tenancy mode | `npm run test:e2e:tenancy` | 6 | 0 | 0 | **Pass with `FINAL_SHOTS=1`** (all 6 tests, including the screenshot steps) on `8101b52`. The plain run on `8101b52` could not start its server (no production build at that moment): 1 failed "server did not start", 5 not run | `8101b52` |
| Cold development | `npm run test:e2e:dev` | 5 | 0 | 0 | **Pass** | `8101b52` |
| Final screenshots | `FINAL_SHOTS=1 npx playwright test tests/e2e/final-software-screenshots.spec.ts --workers=1` | 8 | 0 | 0 | **Pass**; its 41 images and PDFs are committed in `docs/reports/screenshots/final-software/` | `8101b52` |
| Household benchmark | `BENCH=1 … phase5-bench.spec.ts` | 1 | 0 | 0 | **Pass**; `docs/database/benchmarks/phase5-1-final-household-benchmark.json` | `8101b52` |
| Firmware | `npm run test:fw` | all checks | 0 | 0 | **Pass** | `3449b53` |
| Python and ML | `npm run test:py` | 6 | 0 | 0 | **Pass** | `3449b53` |
| Contrast | `python scripts/contrast.py` | 33 | 0 | 0 | **Pass** | `3449b53` |
| Dependency audit | `npm audit`, `npm audit --omit=dev` | — | — | — | **0 vulnerabilities** both | `3449b53` |
| Accessibility (axe, in the page suites) | part of the production browser suite | — | — | all | **Not executed** on the final code (see production browser) | — |
| Concurrency benchmark | `scripts/bench-tenancy.ts --tenants=25 --days=30` | see below | | | **Pass** for concurrency; two non-concurrency timeouts recorded honestly | `2bd2a6f` |

### Concurrency (CLOSE-17), `docs/database/benchmarks/phase5-2-tenancy-benchmark.json`

| Measure | Phase 4.5 (before the pool fix) | Phase 5.1 (`8101b52`) | Phase 5.2 (`2bd2a6f`) |
|---|---|---|---|
| 25 simultaneous household status requests | 9 failed, 1,192 ms | 0 failed, 614 ms | 0 failed (25 × HTTP 200 equivalent), wall 2,511 ms, median 1,715 ms, p95 2,460 ms |
| 75 simultaneous requests (3 per household, > global in-flight limit 20) | — | — | 0 failed, wall 6,662 ms, median 4,226 ms, p95 6,580 ms; peak 49 waiting, 20 in flight, 34 household connections; 0 saturation refusals; no request waited past the 5 s acquire bound plus query time |
| Failure isolation (one household database unreachable) | — | reported 23/24 (benchmark indexing bug) | 24/24 other households served; the unreachable one fails; fail-fast while backing off 3 ms |

Pool limits: 2 connections per household, 16 cached pools, 20 transactions in flight, 5 s acquire timeout (then 503 `TENANT_POOL_SATURATED`), 15 s statement timeout. Latencies are higher than in Phase 5.1 because the laptop had 1.9–2.4 GB free (5.1: 3.9 GB); the 30-day raw analytics fallback hit `QUEUE_TIMEOUT` in both runs (the normal hybrid path: 52 ms), and the manual retention dry run over 800,000 eligible rows hit the 15 s statement timeout (Phase 5.1: 8.3 s). Retention is a manual operator command, not part of the worker or the web application.

## Real-installation checks (Phase 5.2, `jk_dev` after adoption)

| Check | Result |
|---|---|
| Registration, verification, sign-in, household creation, virtual device, practice emergency, logout, sign-in (real browser, real app) | Pass (test account `closure.check@jk.local`) |
| Automatic household database provisioning | Pass (ready in 6 s) |
| Cross-household database access with real credentials | refused (42501) in every combination |
| All 5 original accounts load; members served from their own household database; other household refused | Pass |
| Household backup and verified restore (both households) | `identityOk`, `countsMatch`, 0 superuser-owned objects, schema 2 |
| `dev:all` preflight, start, status, stop; worker maintenance passes; 5-minute offline tick | Pass (HTTP 200, 0 failed maintenance passes) |

## Specialised runs on the final code

| Run | Command | Result |
|---|---|---|
| Household benchmark | `BENCH=1 BENCH_OUT=… npx playwright test tests/e2e/phase5-bench.spec.ts --workers=1` | `docs/database/benchmarks/phase5-1-household-benchmark.json` (on `64e7221`) |
| A/B against Phase 5 code | the same spec on a worktree of `50d695e`, then on `64e7221`, back to back | `docs/database/benchmarks/phase5-1-ab/`; no regression (master report §39) |
| Final screenshots | `FINAL_SHOTS=1 npx playwright test tests/e2e/final-software-screenshots.spec.ts --workers=1`; tenancy states with `FINAL_SHOTS=1 npm run test:e2e:tenancy` | `docs/reports/screenshots/final-software/` |

## Coverage by area

| Area | Main evidence |
|---|---|
| Authentication and sessions | `auth-hardening.spec.ts`, `auth-runtime.spec.ts`, `services.test.ts` |
| Households, seats, invitations, transfer | `phase2-household.test.ts`, `household-security.spec.ts`, `flows.spec.ts`, `phase2-ui.spec.ts` |
| Cross-household and role boundaries | `household-security.spec.ts`, `route-guards.test.ts`, `phase4-system.spec.ts` |
| Tenancy (isolation, routing, provisioning, maintenance, backup, legacy migration) | `tests/tenancy/*`, `tests/e2e-tenancy/database-mode.spec.ts` |
| Database privileges | `phase4-roles.test.ts`, `isolation.test.ts` |
| Rollups and analytics equivalence | `phase4-rollups.test.ts`, `maintenance.test.ts`, analytics integration tests |
| Normal-user and emergency | `phase5.spec.ts`, `phase5-domain.test.ts`, `phase5-safety.test.ts` |
| Administrator analytics, print, CSV | `phase3-analytics.spec.ts`, `phase3-1-layout.spec.ts` |
| Platform administration | `phase4-system.spec.ts`, platform tests |
| Tutorials (all 26) | `phase4-5-tutorials.spec.ts` |
| Accessibility and responsive | `a11y-responsive.spec.ts`, axe in the page suites, `scripts/contrast.py` |
| Offline and PWA | `phase5.spec.ts` (service worker, network lost and restored), `a11y-responsive.spec.ts` |
| Security headers and CSP | `auth-hardening.spec.ts` |

## Runs earlier in Phase 5.1 (not evidence for the final code)

| When | Code | Result |
|---|---|---|
| First regression | `33409b8` | lint, tsc, build clean; `npm test` 404/404; browser groups g1 23/23, g2 20/21 (one `read ECONNRESET` at sign-in in `phase2-ui.spec.ts`, see the troubleshooting guide), g3 29/29, g4 16/16 |
| Rerun of g2 | `64e7221` (tests only) | 21/21 |
| g4 with the new scenario tests | `64e7221` | 17/17 |
| `database-mode.test.ts` with scenario I | `64e7221` | 15/15 |
| Cold development | `64e7221` | 5/5 |
| Analytics and layout specs after the summary fix | `e41fe12` | 15/15 |
