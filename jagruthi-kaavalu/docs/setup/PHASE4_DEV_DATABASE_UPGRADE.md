# Upgrading `jk_dev` to Phase 4

`jk_dev` was **not** changed during Phase 4. Its state (read-only check, 2026-12-01): migrations 0001–0005
applied; 0006–0012 pending; 2 households, 4 memberships, 3 devices, 0 raw readings, 1 system administrator.
The 0005 → latest path is tested with data (`migration-upgrade.test.ts`). **Never run `npm run db:reset`
on `jk_dev`.**

## Steps (PowerShell, from the project folder; stop `npm run dev` first)

```powershell
# 0. Optional but recommended: back up
pg_dump -Fc -d jk_dev -f jk_dev-before-phase4.dump

# 1. Apply forward migrations 0006-0012 with the owner login (the current DATABASE_URL works)
npm run db:migrate

# 2. Create the restricted logins (passwords generated into .env.db-roles.local, never printed)
npm run db:roles -- --apply --generate
npm run db:roles -- --check

# 3. Edit .env.local yourself (see below), then start the app
npm run dev
```

`.env.local` after adoption (replace `<…>` with the generated passwords; keep the owner URL only in
`MIGRATION_DATABASE_URL`):

```dotenv
MIGRATION_DATABASE_URL=postgres://postgres:<owner-password>@localhost:5432/jk_dev
DATABASE_URL=postgres://jk_app:<JK_APP_DB_PASSWORD>@localhost:5432/jk_dev
MAINTENANCE_DATABASE_URL=postgres://jk_worker:<JK_WORKER_DB_PASSWORD>@localhost:5432/jk_dev
```

URL-encode passwords if they contain `@ : / ?` (the generated ones are URL-safe).

## After migration 0011

`jk_dev` has no raw readings, so the rollup backfill is already complete. If readings exist later from
before the upgrade, run once: `npm run analytics:rollup -- --backfill`.

## Verify

* `/system/health`: runtime connection role `jk_app`, "Restricted".
* `npm run analytics:rollup -- --status` (as `jk_worker`).

## Rollback

Set `DATABASE_URL` back to the owner URL and restart. Migrations are forward-only; to undo them, restore
the dump from step 0.
