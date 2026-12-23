# Phase 4.5: database-per-household tenancy — setup and operation (Windows, PowerShell)

This guide sets up **database tenancy mode**. In this mode, each household's private data lives in its own PostgreSQL database, on the **same PostgreSQL server** as the control plane. These are separate databases, not separate servers.

The default mode remains **shared** (Phase 4 behaviour). Nothing in this guide is needed to keep running in shared mode.

> Use this guide for a **new, empty** control database, or for a throwaway one.
>
> Converting the existing `jk_dev` (or any database with real households) is a different, separately approved procedure: [PHASE4_5_DEV_DATABASE_UPGRADE.md](PHASE4_5_DEV_DATABASE_UPGRADE.md).
>
> **Never run `npm run db:reset` on `jk_dev`.**

PostgreSQL's tools are not on `PATH` on this machine. Either add them for the session:

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\16\bin"
```

or set `PG_BIN` for the backup commands:

```powershell
$env:PG_BIN = "C:\Program Files\PostgreSQL\16\bin"
```

## 1. Identities

| Login / role | Kind | Rights | Used by |
|---|---|---|---|
| `postgres` (or your owner login) | superuser | everything | migrations and the one-time setup commands below only |
| `jk_app` | login | member of `authenticated`, `jk_service` | the web application (`DATABASE_URL`) |
| `jk_worker` | login | member of `jk_maintenance` | the maintenance worker (`MAINTENANCE_DATABASE_URL`) |
| `jk_provisioner` | login, **CREATEDB + CREATEROLE, not superuser** | member of `jk_provisioning` | creating household databases and roles (`PROVISIONER_DATABASE_URL`). Never used by the web application. |
| `jk_owner` | NOLOGIN, no special attributes | owns every control-plane object after `adopt-ownership` | SECURITY DEFINER functions run as this role, not as a superuser |
| `jk_t_<16 hex>_o` | NOLOGIN, per household | owns one household database | provisioner via `SET ROLE` only |
| `jk_t_<16 hex>` / `jk_t_<16 hex>_m` | login, per household | runtime / maintenance in that one database (CONNECT nowhere else) | the router and the worker; passwords are stored only AES-256-GCM-encrypted in the control plane |

The web application cannot create databases or roles.

Household database names come from a SHA-256 of the household id, computed by the server. They are never taken from a request.

## 2. One-time setup of a new control database

Run in PowerShell from the project folder. Replace the `<…>` placeholders. Generate passwords; never reuse one.

```powershell
# a) the control database (empty), migrated by the owner
& "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres jk_control
$env:DATABASE_URL = "postgres://postgres:<owner-password>@localhost:5432/jk_control"
npm run db:migrate

# b) restricted web/worker logins (Phase 4 tool; passwords go to .env.db-roles.local, never printed)
npm run db:roles -- --apply --generate

# c) tenancy group roles + the provisioner login (not a superuser)
$env:CONTROL_ADMIN_URL    = "postgres://postgres:<owner-password>@localhost:5432/jk_control"
$env:PROVISIONER_PASSWORD = "<new 24+ character password>"
npm run tenancy -- roles --provisioner jk_provisioner

# d) non-superuser ownership of every control-plane object (P4.5-18)
npm run tenancy -- adopt-ownership

# e) the credential-encryption key: store it OUTSIDE the repository and the database
npm run tenancy -- new-key --id v1
#    -> put the printed "v1:<base64>" into TENANT_SECRET_KEYS and set TENANT_SECRET_ACTIVE_KEY=v1

# f) switch the control plane to database mode (do this before any household exists)
& "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -d jk_control -c "update public.tenancy_settings set mode = 'database'"
npm run tenancy -- service-privileges database
```

`.env.local` for the web application and the worker. URL-encode any password that contains `@ : / ?`.

```dotenv
TENANCY_MODE=database
DATABASE_URL=postgres://jk_app:<pw>@localhost:5432/jk_control
MAINTENANCE_DATABASE_URL=postgres://jk_worker:<pw>@localhost:5432/jk_control
PROVISIONER_DATABASE_URL=postgres://jk_provisioner:<pw>@localhost:5432/jk_control
TENANT_SECRET_KEYS=v1:<base64 32 bytes>
TENANT_SECRET_ACTIVE_KEY=v1
# optional (defaults shown): 2 x 16 = 32 household connections per process
TENANT_POOL_PER_TENANT=2
TENANT_POOL_MAX_POOLS=16
TENANT_POOL_GLOBAL_MAX=20
```

Mode safety:
- `TENANCY_MODE` must equal `tenancy_settings.mode`.
- If they differ, household pages answer **503 `TENANCY_MODE_MISMATCH`**. They do not silently read the wrong database.

## 3. Running

```powershell
npm run build
npm run start                          # web application (no CREATEDB, no credentials of its own)
npm run tenancy -- worker              # provisioning, device jobs, hourly rollups, platform sync (loop)
npm run tenancy -- status              # registry states and open jobs
```

### What happens when a household is created
1. `create_household()` registers the household database (status `pending`) and queues a `provision` job in the same transaction.
2. The worker's provisioner:
   - creates the database and its three roles;
   - applies `supabase/tenant/*.sql`;
   - binds the identity;
   - stores encrypted credentials;
   - validates the database.
3. Until the database is `ready`, the household's pages answer 503 `TENANT_NOT_READY`. They never fall back to shared tables.

## 4. Windows Task Scheduler (instead of a long-running worker)

1. Create a task "Jaagruthi Kaavalu worker", running as your Windows user, triggered **at log on**. Under *Settings*, choose "If the task is already running: do not start a new instance".
2. Set the action:
   - **Program**: `C:\Program Files\nodejs\npm.cmd`
   - **Arguments**: `run tenancy -- worker`
   - **Start in**: `P:\5TH SEM MAIN EL\jagruthi-kaavalu`

   The variables come from `.env.local` in that folder.
3. Alternatively, run a single pass every 5 minutes with the arguments `run tenancy -- worker --once`, triggered daily and repeated every 5 minutes for 1 day.

Or, from PowerShell:

```powershell
$a = New-ScheduledTaskAction -Execute "C:\Program Files\nodejs\npm.cmd" -Argument "run tenancy -- worker --once" -WorkingDirectory "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
$t = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName "JK tenancy worker" -Action $a -Trigger $t -Settings (New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew)
# remove it again:
Unregister-ScheduledTask -TaskName "JK tenancy worker" -Confirm:$false
```

The task was **documented, not registered,** during Phase 4.5. Nothing was added to this computer's scheduler.

## 5. Routine operations

| Task | Command |
|---|---|
| Provision waiting households now | `npm run tenancy -- provision --pending` |
| Retry one household | `npm run tenancy -- provision <household-id>` |
| Apply new household-schema migrations | `npm run tenancy -- migrate --all`. Each household is migrated separately; a failure marks it `upgrade_required` and the others continue. |
| Rotate one household's database passwords | `npm run tenancy -- rotate <household-id>`. Old passwords stop working immediately, and pools re-open with the new version. |
| New master key | `npm run tenancy -- new-key --id v2`. Add it to `TENANT_SECRET_KEYS`, set `TENANT_SECRET_ACTIVE_KEY=v2`, run `npm run tenancy -- rewrap`, and remove `v1` only after `rewrap` reports `remaining: 0`. |
| Rollups and platform sync | `npm run tenancy -- rollup` / `npm run tenancy -- sync` |
| Raw-data retention (dry run first) | `npm run tenancy -- retention <id> --days 30`, then add `--execute` |
| Back up one household | `npm run tenancy -- backup <id> --out D:\jk-backups`. The archive contains that household's private data. |
| Check a backup restores | `npm run tenancy -- restore --file <archive.dump>` (scratch database, dropped afterwards) |
| Disaster recovery of one household | `npm run tenancy -- restore --file <archive.dump> --replace <exact database name>`. Writes after the backup are lost. |
| Remove **test** household databases | `npm run tenancy -- cleanup-test`. Only `jk_tt_` / `jk_tr_` databases whose identity row says `is_test`; never `jk_t_`, never `jk_dev`. |

Archiving a household **never** drops its database. Its history is retained, and the registry records `archived`.

## 6. Limits on this machine

- `max_connections` is 100.
- Each process (web, worker, each CLI run) holds at most `TENANT_POOL_MAX_POOLS × TENANT_POOL_PER_TENANT` household connections (32 by default), plus its control-plane pool.
- With the web server and the worker both running, that is ≤ 64 household connections plus about 15 control-plane connections.
- Do not raise the limits without lowering something else.
