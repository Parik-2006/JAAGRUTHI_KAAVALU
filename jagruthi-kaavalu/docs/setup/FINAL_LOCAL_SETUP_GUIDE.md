# Final local setup guide (Windows, PowerShell)

This guide sets up the final software on a new Windows machine. It consolidates README "Run it locally", the Phase 4 role setup and the Phase 5 push/PWA notes. For an **existing** `jk_dev`, do not follow this guide: use [FINAL_DATABASE_ADOPTION_RUNBOOK.md](FINAL_DATABASE_ADOPTION_RUNBOOK.md).

Everything here is free: Node.js, PostgreSQL 16, Python (ML only), g++ (firmware tests only). No paid service is required. Web Push is optional and uses the browsers' own free push services.

**Never run `npm run db:reset` on a database whose data you want to keep.**

## 1. Requirements

| Tool | Version used in Phase 5.1 | Needed for |
|---|---|---|
| Node.js | 24.x (20+ works) | everything |
| PostgreSQL | 16.x (15+ works), local superuser `postgres` | everything |
| Python | 3.11+ | `npm run test:py` and ML only |
| g++ | any recent | `npm run test:fw` only |

Add the PostgreSQL tools to the session's path:

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\16\bin"
```

## 2. Install and configure

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
npm ci
Copy-Item .env.example .env.local
```

Edit `.env.local` in an editor:
- `DATABASE_URL=postgres://postgres:<owner-password>@localhost:5432/jk_dev`
- `TEST_DATABASE_URL=postgres://postgres:<owner-password>@localhost:5432/jk_test` (the test suites **reset** this database; never point it at `jk_dev`)
- `SESSION_SECRET=` 64 random hex characters, for example from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `APP_URL=http://localhost:3000`, `AUTH_MODE=local`, `NEXT_PUBLIC_AUTH_MODE=local`, `LOCAL_MAILBOX=1`
- `SYSTEM_ADMIN_EMAILS=` the email(s) that should become system administrators

Optional Web Push keys: run `npm run vapid` and **copy the two printed lines into `.env.local` by hand**. Do not use `npm run vapid >> .env.local` in Windows PowerShell 5.1: the redirection writes UTF-16, which the loader cannot read.

## 3. Databases

```powershell
createdb -U postgres jk_dev
createdb -U postgres jk_test
npm run db:migrate          # 16 migrations; safe to re-run
npm run db:seed             # demo accounts (first time only)
```

## 4. Least-privilege logins (recommended)

```powershell
npm run db:roles -- --apply --generate      # passwords go to .env.db-roles.local, never printed
npm run db:roles -- --check
```

Then in `.env.local`: keep the owner URL as `MIGRATION_DATABASE_URL`, set `DATABASE_URL` to the `jk_app` login and `MAINTENANCE_DATABASE_URL` to the `jk_worker` login (see [PHASE4_DEV_DATABASE_UPGRADE.md](PHASE4_DEV_DATABASE_UPGRADE.md)).

## 5. Database-per-household mode (optional)

**This laptop (Phase 5.2):** `jk_dev` is already adopted in database mode as described in `FINAL_DATABASE_ADOPTION_RUNBOOK.md`; nothing in this section needs to be repeated. On a new machine: Shared mode (RLS isolation in one database) is the default and needs nothing more. For one PostgreSQL database per household, follow [PHASE4_5_TENANCY_SETUP.md](PHASE4_5_TENANCY_SETUP.md) §2 on a **new** control database **before any household exists**. It needs the provisioner login, a credential-encryption key kept outside the repository, `TENANCY_MODE=database`, and a running worker (`npm run tenancy -- worker`).

## 6. Start

```powershell
npm run dev:all                     # preflight checks, then web (APP_URL port) + worker + offline tick (Phase 5.2)
npm run dev -- -p 3000              # web only, development, no service worker (-p: a PORT variable may be set on this laptop)
# or production (service worker, offline guide, install prompt):
npm run build; npm run start
```

Demo accounts (password `kaavalu2026`, local demonstration only): `admin@jk.local` (household administrator, Kannada), `ravi@jk.local` (member, English), `meena@jk.local` (member, Hindi), `engineer@jk.local` (system administrator).

Daily use: [FINAL_DAILY_STARTUP_GUIDE.md](FINAL_DAILY_STARTUP_GUIDE.md). Problems: [SOFTWARE_TROUBLESHOOTING_GUIDE.md](SOFTWARE_TROUBLESHOOTING_GUIDE.md).

## 7. Verify the installation

```powershell
npm run lint; npm run typecheck
npm test                            # resets jk_test; ~9 minutes on the Phase 5.1 laptop
npx playwright install chromium     # once
npx playwright test tests/e2e/flows.spec.ts --workers=1     # resets jk_e2e
```

The full regression sequence (memory-conscious, one browser worker) is in [FINAL_DAILY_STARTUP_GUIDE.md](FINAL_DAILY_STARTUP_GUIDE.md) §4.
