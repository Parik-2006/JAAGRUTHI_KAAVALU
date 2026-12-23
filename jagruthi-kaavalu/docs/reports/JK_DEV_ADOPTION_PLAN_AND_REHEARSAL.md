# `jk_dev` adoption: plan, affected records and rehearsal result

**Status (15 December 2026, Phase 5.2): ADOPTED.** The owner approved D1–D7 and the adoption ran on `jk_dev` as rehearsed; see §6. Sections 1–5 are the plan and rehearsal as written on 8 December.

The procedure is `docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md`, Parts A to E. This file covers what it will touch on `jk_dev`, how the backup and rollback work, and what happened when the whole runbook ran on a restored copy on 8 December 2026. Only counts are given here, with no names, email addresses, household ids or secrets.

## 1. Current state of `jk_dev` (read-only queries, 8 December 2026)

| Item | Value |
|---|---|
| Migrations applied | 5 of 16 (latest `20261129000005_simulation_heartbeat.sql`) |
| Runtime connection | `postgres` (superuser), from `DATABASE_URL` in `.env.local` |
| Tenancy | `TENANCY_MODE` unset (shared); no control-plane tables |
| `PUBLIC` CONNECT on `jk_dev` | granted |
| SECURITY DEFINER functions owned by a superuser | 27 |
| VAPID key pair, `TENANT_SECRET_KEYS`, `CRON_SECRET` | not set (`VAPID_SUBJECT` is set) |

## 2. Affected records

Every non-empty table in `jk_dev`:

| Table | Rows | What adoption does with them |
|---|---|---|
| `auth.users` | 5 | unchanged (stay in the control plane) |
| `local_auth.credentials` (password hashes) | 5 | unchanged; nobody has to reset a password |
| `public.profiles` | 5 | unchanged |
| `public.user_preferences` | 5 | unchanged |
| `public.households` | 2 | unchanged in the control plane; each gets its own database |
| `public.household_members` | 4 (2 administrators, 2 members) | unchanged; one account has no household |
| `public.devices` | 3 (1 physical, 2 virtual) | registry stays in the control plane; the 2 household devices are copied into their household's database; 1 unpaired device stays in the control plane only |
| `public.device_credentials` | 2 | unchanged (device secrets keep working) |
| `public.device_status` | 3 | copied per household |
| `public.device_pairing_tokens` | 2 | unchanged |
| `public.household_invitations` | 2 | unchanged |
| `public.audit_logs` | 3 | copied per household where they belong to one |
| `public.tutorial_progress` | 6 | unchanged |
| `public.rate_limits`, `local_auth.email_tokens`, `local_auth.mail_outbox` | 3, 1, 2 | unchanged |

Sensor readings, alerts, acknowledgements, commands, notifications and simulation tables are all empty in `jk_dev` today. The legacy-migration plan counts 2 and 5 household rows for the two households.

Nothing is deleted. After the cutover the shared-table rows stay where they are and are ignored in database mode. Purging them is a separate, later decision.

## 3. Backup and rollback

| Stage | Backup or undo |
|---|---|
| Before anything | `pg_dump -Fc` of `jk_dev` to `D:\jk-backups\jk_dev-before-final-adoption.dump` (D: has about 127 GB free), restored into a scratch database and counted before continuing (runbook Steps 2–3) |
| Part A (migrations) | restore the dump into a new database and point `DATABASE_URL` at it |
| Part B (restricted logins) | put the owner URL back in `DATABASE_URL` |
| Part C (ownership, CONNECT) | `REASSIGN OWNED BY jk_owner TO postgres` in `jk_dev` and `GRANT CONNECT ... TO PUBLIC`, or restore the dump |
| Part D (household databases) | `npm run tenancy -- legacy-migrate rollback --confirm jk_dev`, then `TENANCY_MODE=shared`; for a complete return, restore the dump |

The rehearsal exercised the Part D rollback and the household backup and restore. It did not exercise the full-dump restore over a changed database, but Step 3 restores the same dump into a scratch database, which proves the dump is usable.

## 4. Rehearsal on an isolated copy

`jk_dev` was read once with `pg_dump` (184,753 bytes). The dump was restored into `jk45_adopt_rehearsal`, and every runbook step ran against that copy. The copy used the test prefix `jk_tt_` for household databases and rehearsal-only role names (`jk_app_rehearsal`, `jk_worker_rehearsal`, `jk45_reh_provisioner`), so nothing could collide with names the real adoption will use. The commands were the ones the runbook gives: `npm run db:migrate`, the same `provisionLoginRoles()` that `npm run db:roles` uses, and `npm run tenancy -- adopt-ownership | roles | new-key | legacy-migrate ... | status | backup | restore`. The whole run took about two and a half minutes.

| Step | Result on the copy |
|---|---|
| 3. restore and compare | table counts and fingerprints identical to `jk_dev` |
| 5. migrations 0006–0016 | 16 of 16 applied; identity, password, profile, household, membership, device and device-credential fingerprints unchanged |
| 6. restricted logins | runtime login is not a superuser; groups `jk_service` and `jk_maintenance` have no superuser or BYPASSRLS |
| 7. ownership | 151 objects moved to `jk_owner`; superuser-owned SECURITY DEFINER functions 27 → 0 |
| 8. CONNECT | `PUBLIC` CONNECT revoked |
| 10. discover, plan | 2 households, 1 device without a household, no blockers |
| 11. provision, copy, validate | 2 household databases ready; validation `ok` for both (row counts and content fingerprints) |
| 12. cutover | control plane switched to database mode |
| 14. application as the restricted login, `TENANCY_MODE=database` | all 5 accounts load the way `getCurrentUser()` loads them; all 4 household members get their own household's status from their household database; no failures |
| 15. status and isolation | 2 household databases `ready`, schema version 2; no `PUBLIC` CONNECT and no other household's logins on any household database |
| after | identity, password-hash, profile, household, membership, device and device-credential fingerprints still identical to `jk_dev` |
| 16. backup and verified restore | household archive written; restore check `identityOk`, `countsMatch`, 0 superuser-owned objects, schema version 2 |
| rollback | `rolledBack: true`, mode back to `shared`, fingerprints still identical to `jk_dev` |

Afterwards `jk_dev` was inventoried again: table counts and fingerprints are identical to before, it still has 5 migrations, and `PUBLIC` CONNECT and the 27 superuser-owned functions are unchanged. The rehearsal database, its 2 household databases, all rehearsal roles, the dump copy, the rehearsal key and passwords have been deleted. No cluster database changed owner.

Fingerprints are MD5 hashes over ids, emails, password hashes, names, roles and device-secret hashes. They show the values are byte-for-byte the same without printing them.

## 5. What the real adoption needs from you

| # | Decision |
|---|---|
| D1 | approve migrations 0006–0016 on `jk_dev` (Part A) |
| D2 | approve the restricted logins `jk_app` and `jk_worker`, and switching `.env.local` to them (Part B) |
| D3 | approve ownership by `jk_owner` and revoking `PUBLIC` CONNECT on `jk_dev` (Part C); say which other tools (pgAdmin, your own login) need CONNECT |
| D4 | approve the household migration and cutover for the 2 households (Part D), with the web application and device uploads stopped |
| D5 | where the credential-encryption key is kept: outside the repository and outside the database (for example a file under your user profile, or a password manager) |
| D6 | run the maintenance worker by hand, or register a Windows scheduled task yourself (nothing is installed silently) |

You can approve all of it, or stop after any part. After Part A alone the application runs in shared mode with all Phase 2–5 features.

## 6. Actual adoption on `jk_dev` (Phase 5.2, 15 December 2026)

Approved by the owner: Step 0 and D1–D7. Every command is the runbook's; no step was skipped and no failed assertion was bypassed.

| Step | Result |
|---|---|
| Rehearsal still valid? | yes: since the rehearsal only `DevicePicker.tsx` and test files changed; record counts identical |
| Step 0 backups | `D:\jk-backups\2026-12-15-closure\`: `jk_dev-before-closure.dump` (pg_dump -Fc), `cluster-roles-before-closure.sql` (pg_dumpall --roles-only, kept for reference and never restored blindly), `env.local.before-closure`; folder readable by the owner's Windows user and SYSTEM only |
| Backup verification | archive listed (34 table-data entries, dbname `jk_dev`); restored into `jk_dev_backup_check`; counts and 9 content fingerprints identical to `jk_dev`; scratch database dropped |
| D1 migrations | 0006–0016 applied, 16/16; all fingerprints identical afterwards |
| D2 restricted logins | `jk_app` (web) and `jk_worker` (maintenance): login, not superuser, no BYPASSRLS, CREATEDB or CREATEROLE, NOINHERIT; `.env.local` switched (owner URL kept only as `MIGRATION_DATABASE_URL`) |
| D3 ownership and CONNECT | 151 objects moved to `jk_owner`; superuser-owned SECURITY DEFINER functions 27 → 0; SECURITY DEFINER functions executable by `PUBLIC`: 0; RLS on all 45 tables, 87 policies; `PUBLIC` CONNECT revoked on `jk_dev` only (other databases unchanged); CONNECT kept for `postgres`, `jk_app`, `jk_worker`, `jk_owner`, `jk_provisioner`. The only login roles on the server are `postgres`, `jk_app`, `jk_worker`, `jk_provisioner` and the per-household logins; every test login is NOLOGIN |
| D4 provisioner | `jk_provisioner` (CREATEDB, CREATEROLE, not superuser), tenant group roles |
| D4 discover / plan | 2 households, targets `jk_t_…` (production prefix), 0 blockers; 2 and 5 household rows |
| D4 provision / copy / validate | 2 household databases created, tenant schema 2; 3 and 6 rows copied (the extra rows are the 2 `tenant.provisioned` audit entries written by provisioning); validation `ok` (row counts and content fingerprints per table) |
| D4 cutover | control plane in `database` mode; `TENANCY_MODE=database`; 1 `tenancy.cutover` audit row |
| Preservation | accounts and password hashes, profiles, households, memberships, devices, invitations, research consent and the 3 original audit rows: fingerprints identical to the pre-adoption baseline |
| Isolation, real databases | each household's runtime and maintenance login connects to its own database and is refused (42501) by every other household database and by `jk_dev` (12/12, later 3 databases) |
| D5 secrets | tenant credential key `v1`, Web Push key pair, `CRON_SECRET`, provisioner and restricted-login passwords generated without being printed; recovery copies in `%USERPROFILE%\.jaagruthi-kaavalu\` (owner and SYSTEM only), live copies in the git-ignored `.env.local`; tenant passwords stored AES-256-GCM in `tenant_credentials` |
| D6 | `npm run dev:all` (web + worker + offline/push tick); no scheduled task registered |
| D7 | test account `closure.check@jk.local` registered through the real UI, verified, signed in; household "Closure check (test)" created; its database `jk_t_…` provisioned by the worker in 6 s; practice runs on its virtual device; archived through the application's own "last administrator leaves" path (database and records kept, status `archived`) |
| All 5 original accounts | load through the application's own loaders as `jk_app`; each household member reads status and devices from their own household database; the other household is refused (FORBIDDEN) |

Rollback after the cutover is no longer a simple switch: the test household's records exist only in its household database, and new writes go to household databases. Follow `FINAL_BACKUP_AND_RECOVERY_GUIDE.md` and reconcile writes before any rollback. The backups stay until the owner accepts the application.
