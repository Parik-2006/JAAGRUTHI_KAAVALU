# Adopting Phase 4.5 on `jk_dev` — separately approved procedure

**Status: NOT performed.** `jk_dev` was not changed during Phase 4.5.

Read-only check on 2026-12-03:
- migrations 0001–0005 applied (latest `20261129000005_simulation_heartbeat.sql`);
- 2 households, 4 memberships, 3 devices, 0 raw readings;
- no tenancy tables;
- its 27 SECURITY DEFINER functions are owned by `postgres`.

Every step below needs the **owner's explicit approval**. Some steps change who owns objects or which logins may connect, and the legacy migration copies real household records. The CLI enforces this by refusing `jk_dev` unless `TENANCY_ALLOW_PROTECTED=jk_dev` is set for that command.

**Never run `npm run db:reset` on `jk_dev`.**

## Stage 0 — before anything

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\16\bin"
# stop `npm run dev` and any worker first
pg_dump -U postgres -Fc -d jk_dev -f "D:\jk-backups\jk_dev-before-phase4_5.dump"
pg_restore --list "D:\jk-backups\jk_dev-before-phase4_5.dump" | Select-Object -First 5   # the archive is readable
```

## Stage 1 — Phase 4 and 4.5 migrations (schema only; households stay in shared mode)

This stage follows [PHASE4_DEV_DATABASE_UPGRADE.md](PHASE4_DEV_DATABASE_UPGRADE.md), which applies 0006–0013 and creates the restricted logins. Running `npm run db:migrate` then also applies:
- **0014**: the control-plane tables, with mode `shared`; nothing is routed differently;
- **0015**: mode-aware platform functions, identical results in shared mode.

The upgrade path 0005 → latest is tested with data in `tests/integration/migration-upgrade.test.ts`.

```powershell
npm run db:migrate
npm run db:roles -- --apply --generate
```

The application keeps working in shared mode, as it did in Phase 4. You can stop here.

## Stage 2 — non-superuser ownership (P4.5-18)

```powershell
$env:CONTROL_ADMIN_URL = "postgres://postgres:<owner-password>@localhost:5432/jk_dev"
$env:TENANCY_ALLOW_PROTECTED = "jk_dev"
npm run tenancy -- adopt-ownership
Remove-Item Env:TENANCY_ALLOW_PROTECTED
```

What this does:
- moves every object in `public`, `auth`, `jk_meta` and `local_auth` to `jk_owner` (NOLOGIN, not a superuser);
- after that, `npm run db:migrate` keeps it that way automatically.

The tests verify that the platform's exact counts are unchanged (the whole `npm test` suite runs this way).

To undo it: restore the Stage 0 dump into a new database, or reassign the objects back as `postgres` with `REASSIGN OWNED BY jk_owner TO postgres;` in `jk_dev`.

## Stage 3 — CONNECT hardening (P4.5-20)

`jk_dev` still accepts connections from any login (`PUBLIC` has CONNECT).

**Before** you revoke it:
- list every login that uses `jk_dev`: your own, `postgres`, `jk_app`, `jk_worker`, plus pgAdmin and any other tool;
- grant each of them explicitly.

```powershell
psql -U postgres -d postgres -c "grant connect on database jk_dev to postgres, jk_app, jk_worker, jk_provisioner"
psql -U postgres -d postgres -c "revoke connect on database jk_dev from public"
```

A superuser always keeps access, so this cannot lock `postgres` out. If another tool loses access, grant its login CONNECT again.

## Stage 4 — moving existing households into their own databases (legacy migration)

> This copies **real household records**. It requires the owner's separate approval, a maintenance window (web application and device uploads stopped), and the Stage 0 backup.

The tenancy mode is global, so every household is cut over at once.

```powershell
$env:LEGACY_SOURCE_URL        = "postgres://postgres:<owner-password>@localhost:5432/jk_dev"
$env:PROVISIONER_DATABASE_URL = "postgres://jk_provisioner:<pw>@localhost:5432/jk_dev"
$env:TENANCY_ALLOW_PROTECTED  = "jk_dev"
# encryption keys in TENANT_SECRET_KEYS / TENANT_SECRET_ACTIVE_KEY (see PHASE4_5_TENANCY_SETUP.md)

npm run tenancy -- legacy-migrate discover        # households and row counts
npm run tenancy -- legacy-migrate plan            # target databases, preconditions, blockers
npm run tenancy -- legacy-migrate provision       # one database per household (idempotent)
npm run tenancy -- legacy-migrate copy            # one transaction per household; never copies twice
npm run tenancy -- legacy-migrate validate        # row counts + content fingerprints per table
npm run tenancy -- legacy-migrate cutover --confirm jk_dev
```

`cutover`:
- re-validates every household, and refuses if anything changed since the copy;
- switches the control plane to database mode;
- revokes `jk_service` on the shared household tables.

Then set `TENANCY_MODE=database` in `.env.local` and restart. Until you restart, pages answer 503 `TENANCY_MODE_MISMATCH`.

What stays where after cutover:
- Shared-table rows are left **in place** and are not deleted. Platform functions ignore them in database mode, so nothing is counted twice.
- Purging them is a later, separately approved step.

### Rollback

```powershell
npm run tenancy -- legacy-migrate rollback --confirm jk_dev
# then TENANCY_MODE=shared in .env.local and restart
```

Rollback switches back to the shared tables. **Writes made in household databases after the cutover are not copied back.** The household databases are kept, never dropped.

For a complete return to the pre-migration state, restore the Stage 0 dump into a new database and point `DATABASE_URL` at it.

## What was verified without `jk_dev`

Stages 1, 2 and 4 run, with assertions, on throwaway databases:
- `jk_test`, `jk_e2e` and `jk45_control_test` for ownership;
- `jk45_legacy_test` for the full legacy sequence, including a write after the copy being detected, the global-only cutover, and rollback.

Stage 3's revoke/grant pattern runs against the project's test databases on every tenancy test run.
