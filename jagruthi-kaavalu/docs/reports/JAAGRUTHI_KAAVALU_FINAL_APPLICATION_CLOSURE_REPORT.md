# Jaagruthi Kaavalu: final application closure report (Phase 5.2)

15–16 December 2026. Academic prototype, not certified LPG safety equipment. This report covers only what Phase 5.2 changed and verified. The architecture and the Phase 1–5.1 history are in `JAAGRUTHI_KAAVALU_MASTER_SOFTWARE_COMPLETION_REPORT.md`; detailed results are in `FINAL_SOFTWARE_TEST_MATRIX.md`, and the adoption record is in `JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md` §6. No household names, emails, passwords, keys or connection strings appear here.

## 1. Starting state (15 December 2026)

Branch `feature/phase-5-1-final-software-completion` at `1fba050`. 41 regenerated final screenshots and PDFs and 2 benchmark files were uncommitted. `jk_dev` was at migration 5 of 16. The web application connected as the PostgreSQL superuser in shared mode, with 27 superuser-owned SECURITY DEFINER functions and `PUBLIC` CONNECT granted. Web Push keys and `CRON_SECRET` were not set. The data was 5 accounts, 2 households, 4 memberships, 3 devices, 2 invitations and 3 audit records.

## 2. Registration: root cause

`POST /api/auth/register` answered **403 FORBIDDEN** ("You do not have permission to do that."). Since Phase 4 (`f115161`), `asService()` runs service queries as the role `jk_service`. That role existed on the server because test databases had created it, but `jk_dev` had never received migration 0010's grants. The first statement of registration, the rate-limit counter, therefore failed with PostgreSQL **42501** `permission denied for table rate_limits`, and `fromDbError` mapped that to 403. Sign-in failed the same way.

This was reproduced inside a rolled-back transaction. It was not a duplicate email: the failure happens before any account lookup, and no partial account existed (still 5 users).

## 3. Registration: fix

- **Environment:** migrations 0006–0016 (D1), after which registration works.
- **Application (`d47a730`):** on a schema-type error (42501, 42704, 42P01, 42703, 42883), the API compares `jk_meta.migrations` with `supabase/migrations`. If migrations are missing, it answers **503 `DATABASE_UPGRADE_REQUIRED`**, with a message in English, Kannada and Hindi. The check runs only on the error path and is cached for 30 s. If it cannot tell, the original mapping applies, so a genuine permission refusal is never hidden.
- **Regression test** `registration-outdated-schema.test.ts`: on a throwaway database at 0005 it expects 503 (and fails with the original 403 when the fix is removed). After a forward migration, registration succeeds. A duplicate registration gives the same response and creates nothing (no account enumeration).

## 4. Backups and their verification

Everything is in `D:\jk-backups\2026-12-15-closure\`, which only the owner's Windows user and SYSTEM can open. **Keep it until the owner accepts the application.**

| File | Verified |
|---|---|
| `jk_dev-before-closure.dump` | listed; restored into a scratch database; counts and 9 content fingerprints identical; scratch dropped |
| `cluster-roles-before-closure.sql` | role definitions for reference only; never restored wholesale |
| `env.local.before-closure`, `env.local.after-adoption` | copies of the settings file |
| `jk_dev-after-adoption.dump` | listed (52 table-data entries) |
| `households\jk_t_….dump` (+ manifest) ×2 | `tenancy restore` check: `identityOk`, `countsMatch`, 0 superuser-owned objects, schema 2 |

Secrets (tenant key `v1`, Web Push keys, `CRON_SECRET`, login passwords, test-account password) have recovery copies in `%USERPROFILE%\.jaagruthi-kaavalu\`, restricted to the owner and SYSTEM. None of them is in Git, in a backup archive or in this report.

## 5. Approved decisions and what they did

| # | Result |
|---|---|
| D1 | migrations 0006–0016 applied; 16/16 |
| D2 | `jk_app` (web) and `jk_worker` (maintenance): not superuser, no BYPASSRLS, CREATEDB or CREATEROLE, NOINHERIT; the owner URL kept only as `MIGRATION_DATABASE_URL` |
| D3 | 151 objects moved to `jk_owner` (NOLOGIN); superuser-owned SECURITY DEFINER functions 27 → 0; none executable by `PUBLIC`; RLS on all 45 tables, 87 policies; `PUBLIC` CONNECT revoked on `jk_dev` only |
| D4 | `jk_provisioner` (CREATEDB, CREATEROLE, not superuser); 2 households moved into `jk_t_…` databases; validated; cutover; `TENANCY_MODE=database` |
| D5 | keys and secrets as in §4 |
| D6 | `npm run dev:all`; no Windows scheduled task registered |
| D7 | test account and test household (§11), archived afterwards |

## 6. Record preservation

After every stage, the fingerprints of the original records matched the baseline: accounts with password hashes, profiles, households, memberships, devices, invitations, research consent, and the 3 original audit rows.

The legitimate additions are:
- audit rows: 2 × `tenant.provisioned` and 1 × `tenancy.cutover`;
- the approved test account and test household with their records.

Shared-table copies of household rows remain in `jk_dev` and are ignored in database mode. Nothing was deleted, truncated, reset or reseeded.

## 7. Tenant isolation on the real databases

- Each household's runtime and maintenance logins can connect only to their own database. Every other household database and `jk_dev` refuse them with 42501; this was checked for all combinations across 3 databases.
- All 5 original accounts load through the application's own loaders as `jk_app`. Each member is served from their own household database, and the other household is refused with `FORBIDDEN`.
- System health and the platform pages show only aggregates. This is covered by the database-mode browser test, 6/6 on `8101b52`.

## 8. Startup and maintenance

`npm run dev:all` (`9deb116`) first checks:
- settings (by name only);
- PostgreSQL and the restricted login;
- schema 16/16;
- the tenancy mode recorded in the control plane;
- the port, and that no second copy is running.

It then starts `next dev -p <APP_URL port>`, the tenancy worker, and a 5-minute `CRON_SECRET` call to `/api/cron/offline-check`. `dev:status` and `dev:stop` report on it and stop it.

This was verified on the real installation:
- worker maintenance passes ran with 0 failures;
- the hourly rollup and platform sync recorded timestamps;
- every tick answered HTTP 200.

`dev:all` never migrates, resets or seeds, and never prints secrets. It pins the port because the owner's Windows user environment sets `PORT=5000`.

Also in `9deb116`: test runners use `loadTestEnv()`. The installation's operator URLs, encryption keys and `TENANCY_ALLOW_PROTECTED` from `.env.local` can no longer reach a test process, a Next.js test server or a child CLI (unit test `test-env-isolation.test.ts`).

## 9. Defects found in Phase 5.2

| # | Defect | Fix | Test |
|---|---|---|---|
| P52-1 | outdated schema shown as "no permission" | `d47a730` | `registration-outdated-schema.test.ts` |
| P52-2 | after adoption, test runners would have inherited the installation's settings (including the `jk_dev` guard override) | `9deb116` | `test-env-isolation.test.ts` |
| P52-3 | found on the real app: a membership that ended mid-request (archive or removal) showed the generic error page | `3449b53`: the existing translated "No access to this household" state | `household-layout-problem.test.ts` |
| P52-4 | `dev:all` would follow a foreign `PORT=5000` | pinned to the `APP_URL` port | verified on the real app |
| P52-5 | the tenancy benchmark's failure-isolation check disabled a different household from the one it checked (reported 23/24) | `2bd2a6f` | corrected result 24/24 |

## 10. Three application roles

| Role | Verified on the real installation | Verified on isolated databases |
|---|---|---|
| Household member and administrator | test household: registration, onboarding, administrator assignment, virtual device, home, alerts, history, practice runs, logout; the 5 original accounts' data routing (§7) | production browser suite `b043a5f` (117 passed); Vitest `3449b53` |
| System administrator | not signed in: the owner's password is not known to the agent and authentication was not bypassed | database-mode browser `8101b52` (system health, household databases); production suite `b043a5f` |

## 11. Virtual device and emergency software (real installation, test household)

Two practice runs on its virtual device were driven from the real Practice page:
- 110 simulated readings and 0 real sensor readings;
- 1 practice "Possible gas leak" (critical, labelled Practice, later resolved);
- 1 simulated shut-off command `ACKNOWLEDGED`, flagged as simulation;
- the emergency screen puts "leave the area first" at the top and states "No real gas is involved";
- with no readings, the home screen showed "Monitoring unavailable", never "Monitoring active".

No physical device, real number or real recipient was contacted.

## 12. Final regression results

| Group | Result | Commit |
|---|---|---|
| Lint, typecheck | Pass | `3449b53` |
| Unit, integration, tenancy (Vitest) | 417/417 tests passed; one cleanup-hook timeout fixed in `488cc82` (file re-run 1/1) | `3449b53` |
| Firmware parity, Python 6/6, contrast 33/33, `npm audit` (both) 0 vulnerabilities | Pass | `3449b53` |
| Cold-development browser | 5/5 | `8101b52` |
| Database-mode browser (with screenshots) | 6/6 | `8101b52` |
| Final screenshots spec | 8/8 | `8101b52` |
| Production build | **not executed** on the final code (crashed under low memory on `8101b52`; owner stopped automated runs on 16 December) | — |
| Production browser suite (incl. axe accessibility, tutorials) | **not executed** on the final code; last full run `b043a5f`: 117 passed, 1 failed (fixed in `b52b0ba`, affected tests 12/12), 14 skipped | — |

## 13. Concurrency (`2bd2a6f`, 25 households, 30 days of data)

| Measure | Result |
|---|---|
| 25 simultaneous status requests | 25 OK, 0 failed (Phase 4.5: 9 failed); median 1,715 ms, p95 2,460 ms |
| 75 simultaneous (> the 20 in-flight limit) | 75 OK; median 4,226 ms, p95 6,580 ms; peak 49 waiting, 20 in flight; 0 saturation refusals; no hang |
| One household database down | 24/24 others served; the failing one fails fast (3 ms) |

Recorded limitations (1.9–2.4 GB free memory at the time):
- the 30-day raw-analytics fallback timed out (`QUEUE_TIMEOUT`); the normal path took 52 ms;
- the manual retention dry run over 800,000 rows hit the 15 s statement timeout.

## 14. Remaining limitations

- **Production build and full production browser suite on the final code:** not executed, left to owner acceptance.
- **Hardware:** physical ESP32, MQ-6/MQ-2 calibration, DHT22, LED/buzzer and valve.
- **Live services:** Web Push delivery, email delivery, Supabase.
- **Devices:** Android/iOS installation.
- **Reviews:** native-speaker review of the safety text and a manual screen-reader review.
- **Deployment:** production deployment.
- **Already documented:** CSP `unsafe-inline`, no MFA, per-process rate limits, retention on very large backlogs.
- **Rollback:** returning to shared mode is not lossless after new writes to household databases. Reconcile first (`FINAL_BACKUP_AND_RECOVERY_GUIDE.md`).

## 15. Daily startup

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
npm run dev:all          # preflight, then web http://localhost:3000 + worker + offline tick
npm run dev:status       # what runs, household databases, last rollup and sync
npm run dev:stop         # or Ctrl+C in the dev:all terminal
```

PostgreSQL runs as the Windows service `postgresql-x64-16`. Port 3000 must be free: on 16 December, port 3000 was in use by a Vite server from another project (`P:\New folder\shamirsecurity\frontend`). `dev:all` refuses to start until that server is stopped. Details: `docs/setup/FINAL_DAILY_STARTUP_GUIDE.md`.

## 16. Git

| Item | Value |
|---|---|
| Starting point | `feature/phase-5-1-final-software-completion` at `1fba050` |
| Phase 5.2 commits | `d47a730`, `9deb116`, `3449b53`, `488cc82`, `2bd2a6f`, plus the final documentation commit |
| Integration | every phase branch was already contained in the final branch; `main` created from `master` and fast-forwarded to the final commit; all branches kept; no remote, nothing pushed |

## 17. Owner acceptance decision

**Verdict: B. SOFTWARE IMPLEMENTATION VERIFIED, OWNER ACTION REQUIRED.**

- **Done:** registration works on the real application. `jk_dev` is current and restricted, with one database per household. The worker and the one-command startup are in place. Records are preserved and backups are verified.
- **Open:** on 16 December 2026 the owner chose to perform the remaining acceptance manually, so the production build, the full production browser suite on the final code, and the owner's own sign-in as member, administrator and system administrator are **pending manual acceptance**. They are not reported as passed.

Owner checklist:
- [ ] stop the program on port 3000, then `npm run dev:all`;
- [ ] sign in with your own household member, household administrator and system administrator accounts and check Home, Alerts, History, Safety & Help, Profile; Manage → Family, Device, Analytics, Reports (PDF, CSV); `/system`, `/system/health` (runtime `jk_app`, "Restricted", tenancy `database`, household databases `ready`);
- [ ] switch the language to Kannada and Hindi on a phone-sized window;
- [ ] optional: `npm run build` and `npx playwright test --workers=1` with at least 6 GB of memory free;
- [ ] when satisfied, decide when to delete `D:\jk-backups\2026-12-15-closure\` (not before).
