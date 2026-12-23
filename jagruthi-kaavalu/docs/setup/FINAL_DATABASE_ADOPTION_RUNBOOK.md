# Final database adoption runbook: bringing `jk_dev` to the final software (owner-approved)

**Status: PERFORMED on 15 December 2026 (Phase 5.2), all of Parts A–E, owner-approved.** The result is in `docs/reports/JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md` §6. This runbook stays as the procedure for a fresh installation. (Original note: Phase 5.1 did not change `jk_dev`.) This runbook consolidates the Phase 4, Phase 4.5 and Phase 5 upgrade procedures into one ordered sequence. Each command here already exists in the repository and is exercised on throwaway databases by the test suites; nothing in this file is new or untested code.

Phase 5.1 classifies this adoption as a **software acceptance blocker**: the final software is verified on isolated databases, but your own development environment still runs the Phase 1 schema.

**Never run `npm run db:reset` on `jk_dev`.** It erases development data.

## 0. Where `jk_dev` stands (read-only check, Phase 5.1, 8 December 2026)

| Question | Finding |
|---|---|
| Migration state | 5 of 16 migrations applied; latest `20261129000005_simulation_heartbeat.sql` (Phase 1) |
| Data | 2 households, 5 profiles, 3 devices |
| Restricted roles adopted? | No. `.env.local` connects as `postgres` (a superuser). Group roles such as `jk_service` exist cluster-wide from test runs, but `jk_dev` has no Phase 4 grants because its migrations are not applied. |
| Tenancy | `TENANCY_MODE` unset (shared); `jk_dev` has no `tenancy_settings` or `tenant_databases` tables |
| Control plane / household databases | none for `jk_dev`; `jk45_control_test` is the **test** control plane |
| Runtime credentials | only the owner URL in `DATABASE_URL`; no `MAINTENANCE_DATABASE_URL`, `PROVISIONER_DATABASE_URL` or `TENANT_SECRET_KEYS` |
| Maintenance worker | not configured (no scheduled task; none was installed) |
| Web Push | `VAPID_SUBJECT` set; no VAPID key pair, so push is "not configured" (in-app alerts still work) |
| `PUBLIC` CONNECT on `jk_dev` | still granted |
| SECURITY DEFINER functions owned by a superuser | 27 |

Re-check before you start (read-only):

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
$env:Path += ";C:\Program Files\PostgreSQL\16\bin"
psql -U postgres -d jk_dev -c "select name from jk_meta.migrations order by name"
psql -U postgres -d jk_dev -c "select count(*) households from public.households"
```

## Decision points (what needs you)

| # | Decision | Needed for |
|---|---|---|
| D1 | Approve schema upgrade 0006–0016 on `jk_dev` (Part A) | everything after Phase 1 |
| D2 | Approve restricted logins (`jk_app`, `jk_worker`) and switching `.env.local` to them (Part B) | least privilege |
| D3 | Approve non-superuser ownership and the `PUBLIC` CONNECT revoke (Part C) | privilege hardening |
| D4 | Approve the legacy migration and cutover of the 2 existing households into their own databases (Part D) | database-per-household on `jk_dev` |
| D5 | Choose where the credential-encryption key lives (outside the repository and the database) | Part D |
| D6 | Choose whether to run the worker manually or as a Windows scheduled task (Part E) | rollups, sync, provisioning |

You can stop after any part. After Part A the application works in shared mode with all Phase 2–5 features.

---

## Part A: back up, then apply forward migrations (D1)

### Step 1: stop the application

Stop `npm run dev` / `npm run start` and any worker (Ctrl+C in their terminals). Device uploads stop with the server.

### Step 2: back up `jk_dev`

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
$env:Path += ";C:\Program Files\PostgreSQL\16\bin"
New-Item -ItemType Directory -Force "D:\jk-backups" | Out-Null
pg_dump -U postgres -Fc -d jk_dev -f "D:\jk-backups\jk_dev-before-final-adoption.dump"
```

### Step 3: verify the backup restores

```powershell
pg_restore --list "D:\jk-backups\jk_dev-before-final-adoption.dump" | Select-Object -First 5
createdb -U postgres jk_dev_backup_check
pg_restore -U postgres -d jk_dev_backup_check "D:\jk-backups\jk_dev-before-final-adoption.dump"
psql -U postgres -d jk_dev_backup_check -c "select count(*) households from public.households"   # expect 2
dropdb -U postgres jk_dev_backup_check
```

Do not continue unless the count matches Step 0.

### Step 4: review the environment

Open `.env.local` in an editor. Do not paste its contents anywhere. Confirm that `DATABASE_URL` points to `jk_dev` and note the owner password (you need it in Steps 5–6). Keep a copy of the file next to the backup.

### Step 5: apply migrations 0006–0016 (shared mode; households stay where they are)

```powershell
npm run db:migrate
psql -U postgres -d jk_dev -c "select count(*) from jk_meta.migrations"   # expect 16
```

The upgrade path 0005 → latest, with data, is tested by `tests/integration/migration-upgrade.test.ts`. `db:migrate` applies only what is missing, so it is safe to re-run.

**Rollback for Part A:** stop the server, `createdb -U postgres jk_dev_restored`, `pg_restore -U postgres -d jk_dev_restored "D:\jk-backups\jk_dev-before-final-adoption.dump"`, and point `DATABASE_URL` at `jk_dev_restored`.

## Part B: restricted logins (D2)

### Step 6: create the restricted logins

```powershell
npm run db:roles -- --apply --generate      # passwords are written to .env.db-roles.local, never printed
npm run db:roles -- --check
```

Then edit `.env.local` yourself (URL-encode passwords containing `@ : / ?`; the generated ones are URL-safe):

```dotenv
MIGRATION_DATABASE_URL=postgres://postgres:<owner-password>@localhost:5432/jk_dev
DATABASE_URL=postgres://jk_app:<JK_APP_DB_PASSWORD>@localhost:5432/jk_dev
MAINTENANCE_DATABASE_URL=postgres://jk_worker:<JK_WORKER_DB_PASSWORD>@localhost:5432/jk_dev
```

Start the application (`npm run dev`) and check `/system/health`: runtime role `jk_app`, "Restricted". Stop it again before Part C.

**Rollback for Part B:** set `DATABASE_URL` back to the owner URL and restart.

## Part C: ownership and CONNECT hardening (D3)

### Step 7: non-superuser ownership of every object

```powershell
$env:CONTROL_ADMIN_URL = "postgres://postgres:<owner-password>@localhost:5432/jk_dev"
$env:TENANCY_ALLOW_PROTECTED = "jk_dev"
npm run tenancy -- adopt-ownership
Remove-Item Env:TENANCY_ALLOW_PROTECTED, Env:CONTROL_ADMIN_URL
```

This moves every object in `public`, `auth`, `jk_meta` and `local_auth` to `jk_owner` (NOLOGIN, not a superuser), so SECURITY DEFINER functions no longer run as a superuser. Undo: `REASSIGN OWNED BY jk_owner TO postgres;` in `jk_dev`, or restore the backup.

### Step 8: revoke `PUBLIC` CONNECT

First list every login that uses `jk_dev` (yours, `postgres`, `jk_app`, `jk_worker`, pgAdmin and other tools), then:

```powershell
psql -U postgres -d postgres -c "grant connect on database jk_dev to postgres, jk_app, jk_worker"
psql -U postgres -d postgres -c "revoke connect on database jk_dev from public"
```

A superuser always keeps access. If a tool loses access, grant its login CONNECT again. (Add `jk_provisioner` to the grant after Step 9 if you continue to Part D.)

## Part D: one database per household (D4, D5)

> This copies **real household records** into new databases. It needs a maintenance window (web application and device uploads stopped) and the Step 2 backup.

### Step 9: prepare the control plane

After Part A, `jk_dev` **is** the control plane (migrations 0014–0016 created its registry tables, in mode `shared`).

```powershell
$env:CONTROL_ADMIN_URL    = "postgres://postgres:<owner-password>@localhost:5432/jk_dev"
$env:PROVISIONER_PASSWORD = "<new 24+ character password>"
$env:TENANCY_ALLOW_PROTECTED = "jk_dev"
npm run tenancy -- roles --provisioner jk_provisioner
npm run tenancy -- new-key --id v1
```

Store the printed `v1:<base64>` **outside the repository and outside the database** (D5), then add to `.env.local`:

```dotenv
PROVISIONER_DATABASE_URL=postgres://jk_provisioner:<pw>@localhost:5432/jk_dev
TENANT_SECRET_KEYS=v1:<base64 32 bytes>
TENANT_SECRET_ACTIVE_KEY=v1
```

Load them into the current PowerShell session for the CLI (the CLI reads explicit variables, never `DATABASE_URL`):

```powershell
$env:PROVISIONER_DATABASE_URL = "postgres://jk_provisioner:<pw>@localhost:5432/jk_dev"
$env:TENANT_SECRET_KEYS       = "v1:<base64 32 bytes>"
$env:TENANT_SECRET_ACTIVE_KEY = "v1"
$env:LEGACY_SOURCE_URL        = "postgres://postgres:<owner-password>@localhost:5432/jk_dev"
```

### Step 10: dry run of the household migration

```powershell
npm run tenancy -- legacy-migrate discover        # households and row counts
npm run tenancy -- legacy-migrate plan            # target databases, preconditions, blockers
```

Read the plan. Stop here if it lists blockers.

### Step 11: provision, copy and validate

```powershell
npm run tenancy -- legacy-migrate provision       # one database per household (idempotent)
npm run tenancy -- legacy-migrate copy            # one transaction per household; never copies twice
npm run tenancy -- legacy-migrate validate        # row counts and content fingerprints per table
```

### Step 12: approve the cutover

```powershell
npm run tenancy -- legacy-migrate cutover --confirm jk_dev
```

`cutover` re-validates every household and refuses if anything changed since the copy; it switches the control plane to database mode and revokes `jk_service` on the shared household tables. Then set `TENANCY_MODE=database` in `.env.local`. Until the server restarts with it, pages answer 503 `TENANCY_MODE_MISMATCH` (they never read the wrong database).

Shared-table rows stay in place (not deleted, ignored in database mode). Purging them is a later, separately approved step.

**Rollback for Part D:**

```powershell
npm run tenancy -- legacy-migrate rollback --confirm jk_dev
# then TENANCY_MODE=shared in .env.local and restart
```

Writes made in household databases after the cutover are **not** copied back. The household databases are kept. For a complete return, restore the Step 2 backup.

**After the cutover `jk_dev` is your live control plane.** The tenancy CLI refuses any URL that targets `jk_dev` unless `TENANCY_ALLOW_PROTECTED=jk_dev` is set; that applies to `worker`, `status`, `backup` and `restore` too. Once you have approved this adoption, add the line to `.env.local` (the CLI reads it; the web application ignores it):

```dotenv
TENANCY_ALLOW_PROTECTED=jk_dev
MAINTENANCE_DATABASE_URL=postgres://jk_worker:<JK_WORKER_DB_PASSWORD>@localhost:5432/jk_dev
```

and clear the session variables you set by hand:

```powershell
Remove-Item Env:CONTROL_ADMIN_URL, Env:PROVISIONER_PASSWORD, Env:LEGACY_SOURCE_URL, Env:TENANCY_ALLOW_PROTECTED -ErrorAction SilentlyContinue
```

(An alternative, if you prefer to keep `jk_dev` untouched by the CLI, is a new control database as in `PHASE4_5_TENANCY_SETUP.md` §2. That is a different migration path and is not covered by this runbook.)

## Part E: start and verify

### Step 13: start the maintenance worker (D6)

Database mode needs the worker for provisioning new households, device jobs, hourly rollups and platform sync. In its own terminal:

```powershell
npm run tenancy -- worker
```

Shared mode (if you stopped after Part A/B/C) uses the rollup worker instead:

```powershell
npm run analytics:rollup -- --watch
```

Optional, needs VAPID keys: `npm run notifications:retry -- --watch`. A Windows scheduled task is documented in `PHASE4_5_TENANCY_SETUP.md` §4; Phase 5.1 did not register one.

### Step 14: start the application and verify the three roles

```powershell
npm run build
npm run start      # http://localhost:3000
```

Sign in with your own accounts:
- a household member: Home shows a status (not "being set up"), Alerts and History open;
- the household administrator: Manage → Family, Device, Analytics, Reports open;
- the system administrator (`SYSTEM_ADMIN_EMAILS`): `/system/health` shows runtime role `jk_app`, "Restricted", tenancy mode `database`, and every household database `ready`.

### Step 15: verify isolation

```powershell
npm run tenancy -- status     # every household ready, schema version 2, no failed jobs
```

The isolation properties (no cross-household CONNECT, no fallback to the shared tables, 403 for non-members) are proven by the test suites on throwaway databases (`tests/tenancy/isolation.test.ts`, `tests/e2e-tenancy`). On `jk_dev`, confirm that each household's members see only their own household.

### Step 16: verify recovery readiness

```powershell
npm run tenancy -- backup <household-id> --out D:\jk-backups      # the archive holds that household's private data
npm run tenancy -- restore --file D:\jk-backups\<archive>.dump    # verifies in a scratch database, then drops it
```

Expect `identityOk`, `countsMatch` and no superuser-owned objects.

---

## Owner-action checklist

- [ ] D1 approved; Steps 1–5 done; migration count 16
- [ ] D2 approved; Step 6 done; `/system/health` shows "Restricted"
- [ ] D3 approved; Steps 7–8 done
- [ ] D5 key stored outside the repository; D4 approved; Steps 9–12 done; `TENANCY_MODE=database`
- [ ] D6 worker running
- [ ] Steps 14–16 verified
- [ ] Report the results back so that the acceptance checklist can be closed

Until these are done and verified, `jk_dev` adoption stays **open**, and Phase 6 does not start unless you explicitly approve a documented alternative.
