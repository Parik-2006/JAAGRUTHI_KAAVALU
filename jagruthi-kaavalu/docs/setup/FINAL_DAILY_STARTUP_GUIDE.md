# Final daily startup guide (Windows, PowerShell)

Since Phase 5.2, `jk_dev` is adopted: schema 16/16, restricted logins, one PostgreSQL database per household (`TENANCY_MODE=database`). Everything below was run and verified on this laptop on 15 December 2026.

Commands run from the repository folder:

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
```

## 1. What must already be running

PostgreSQL 16 runs as the Windows service `postgresql-x64-16` and starts with Windows. Check it with `Get-Service postgresql*`; start it with `Start-Service postgresql-x64-16` (an administrator PowerShell may be needed).

## 2. Start everything: one command

```powershell
npm run dev:all
```

It first checks, and refuses to start if a check fails:

| Check | Failure message tells you |
|---|---|
| required settings in `.env.local` (names only, never values) | which setting is missing |
| PostgreSQL reachable, web login is the restricted `jk_app` | whether the service is down or the login is wrong |
| schema current (16 migrations) | to back up and run `npm run db:migrate` (it never migrates by itself) |
| `TENANCY_MODE` equals the mode recorded in the control plane | the mismatch |
| port 3000 free, no second `dev:all` running | what is in the way |

Then it starts, in one terminal, with prefixed output:

| Prefix | Process | Does |
|---|---|---|
| `[web]` | `next dev -p 3000` | the application at http://localhost:3000 |
| `[worker]` | `npm run tenancy -- worker` | provisions new household databases, device jobs, hourly rollups, platform sync (every 5 s / 60 s) |
| `[tick]` | every 5 minutes, `GET /api/cron/offline-check` with `CRON_SECRET` | DEVICE_OFFLINE alerts and due Web Push retries |

Your Windows user environment sets `PORT=5000` (probably for another project). A plain `npm run dev` therefore starts on port **5000**, while `APP_URL` (invitation and verification links) says 3000. `npm run dev:all` always uses the `APP_URL` port. Use `dev:all`, or `npm run dev -- -p 3000`.

`dev:all` never runs migrations, resets or seeds, prints no secret, and installs no Windows service or scheduled task.

## 3. Status and stop

| Task | Command |
|---|---|
| Is it running? Preflight, household databases, last rollup and sync | `npm run dev:status` |
| Stop | Ctrl+C in the `dev:all` terminal, or `npm run dev:stop` from another terminal |

## 4. Addresses

| Page | URL | Who |
|---|---|---|
| Application | http://localhost:3000 | everyone |
| Register | http://localhost:3000/auth/register | new accounts |
| Sign in | http://localhost:3000/auth/login | everyone |
| Household home | http://localhost:3000/app | household members |
| Household administration | http://localhost:3000/app/manage | household administrator |
| System administration | http://localhost:3000/system | system administrator (`SYSTEM_ADMIN_EMAILS`) |
| System health | http://localhost:3000/system/health | system administrator |
| Local mailbox (verification and reset links) | http://localhost:3000/dev/mailbox | local development only |

## 5. Troubleshooting

| Symptom | Do |
|---|---|
| `dev:all` prints FAIL | read the line; it names the fix |
| "The app database needs an upgrade" | the code is newer than the database: back up (`FINAL_BACKUP_AND_RECOVERY_GUIDE.md`), then `npm run db:migrate`; for database mode also `npm run tenancy -- migrate --all` |
| "Household data temporarily unavailable" | `npm run dev:status`; is the worker running and the household database `ready`? |
| Port 3000 in use | `Get-NetTCPConnection -LocalPort 3000 -State Listen \| Select-Object OwningProcess`, then close that program. On 16 December 2026 it was a Vite server from another project (`P:\New folder\shamirsecurity\frontend`) |
| Forgot a password | "Forgot password" on the sign-in page; the reset link appears in the local mailbox |
| A new household stays on "being set up" | the worker is not running: start `npm run dev:all` |

## 6. Production-like run (service worker, offline guide, install prompt)

```powershell
npm run build
npm run start -- -p 3000
npm run tenancy -- worker          # in a second terminal
```

## 7. Full regression (memory-conscious, one suite at a time)

The test runners use `loadTestEnv()`: they never inherit the installation's operator URLs, encryption keys or `TENANCY_ALLOW_PROTECTED`, and they never touch `jk_dev`. Stop `dev:all` first.

```powershell
npm run lint; npm run typecheck; npm run build
npm test                                                     # unit + integration + tenancy (resets jk_test)
npx playwright test --workers=1                              # production browser suite on jk_e2e
npm run test:e2e:tenancy                                     # browser suite in database tenancy mode (throwaway control plane)
npm run test:e2e:dev                                         # cold `next dev` runtime check
npm run test:fw; npm run test:py; python scripts/contrast.py
npm audit; npm audit --omit=dev
```

Screenshot and benchmark specs run only when asked: `FINAL_SHOTS=1` and `BENCH=1`.

## 8. After a `git pull` with new migrations

Back up first (`FINAL_BACKUP_AND_RECOVERY_GUIDE.md`), stop `dev:all`, then:

```powershell
npm run db:migrate                  # control plane (uses MIGRATION_DATABASE_URL, the owner)
npm run tenancy -- migrate --all    # household databases: new household-schema versions
```
