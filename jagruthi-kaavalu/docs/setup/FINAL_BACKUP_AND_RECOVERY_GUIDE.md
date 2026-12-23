# Final backup and recovery guide

What can be backed up, how, and how a restore is checked. Commands are Windows PowerShell from the repository folder, with `$env:Path += ";C:\Program Files\PostgreSQL\16\bin"`.

A backup contains private household data (names, emails, alerts, readings). Keep archives off shared folders. The tools below never write passwords or keys into an archive or its manifest (tested).

## 1. Shared mode (one database, e.g. `jk_dev`)

```powershell
New-Item -ItemType Directory -Force "D:\jk-backups" | Out-Null
pg_dump -U postgres -Fc -d jk_dev -f "D:\jk-backups\jk_dev-$(Get-Date -Format yyyyMMdd-HHmm).dump"
```

**Check that it restores** (into a scratch database, never over `jk_dev`):

```powershell
createdb -U postgres jk_restore_check
pg_restore -U postgres -d jk_restore_check "D:\jk-backups\<file>.dump"
psql -U postgres -d jk_restore_check -c "select count(*) from public.households"
dropdb -U postgres jk_restore_check
```

**Recover:** stop the server, restore into a new database (`createdb` + `pg_restore` as above, with a permanent name), point `DATABASE_URL` at it, start. Never `pg_restore --clean` over the live database without a second backup.

Login roles and their passwords are cluster-wide and are **not** in a `pg_dump` archive. After restoring onto another server, recreate them with `npm run db:roles -- --apply --generate`.

## 2. Database mode (control plane + one database per household)

Back up **both** the control plane (membership, registry, encrypted credentials) and each household database.

| Task | Command |
|---|---|
| Control plane | `pg_dump -U postgres -Fc -d <control database> -f D:\jk-backups\control-<date>.dump` |
| One household | `npm run tenancy -- backup <household-id> --out D:\jk-backups` (dump as the household's non-superuser owner, plus a manifest with schema version, row counts and a checksum) |
| Check a household archive | `npm run tenancy -- restore --file D:\jk-backups\<archive>.dump` (restores into a scratch `jk_tr_…` database, checks identity, counts and ownership, drops it) |
| Replace one household from an archive | stop the web server and worker, then `npm run tenancy -- restore --file <archive>.dump --replace <exact database name>` |

The credential-encryption key (`TENANT_SECRET_KEYS`) is not in any backup by design. **Without it, the encrypted household credentials in a control-plane backup cannot be used.** Keep a copy of the key somewhere safe, separate from the backups. If the key is lost, `npm run tenancy -- rotate <household-id>` issues new household passwords (it needs the provisioner login).

### What a household restore does and does not bring back (tested in Phase 5.1)

- Restores that household's data exactly as it was at backup time; writes made after the backup are lost.
- Keeps the database's grants, owner, connection limit and settings, and the live credentials keep working.
- Does **not** change membership: membership is in the control plane. A member removed after the backup stays removed.
- A shut-off command that was queued at backup time and has expired by restore time is marked `EXPIRED` on the device's next poll and is **never delivered** (`tests/tenancy/database-mode.test.ts`, scenario I).
- A tampered archive is refused before anything is restored (checksum).

## 3. What was verified

All of the above ran on throwaway databases (`jk45_control_test`, `jk_tt_…`, `jk_tr_…`) in `tests/tenancy/backup-legacy.test.ts` and `tests/tenancy/database-mode.test.ts`. **No backup or restore was run on `jk_dev`** in Phase 5.1. Off-machine or encrypted backup storage is not part of the software; it is an owner decision.

**Phase 5.2 (15 December 2026):** on the real installation, `jk_dev` was backed up before adoption and that dump was restored into a scratch database with identical counts and content fingerprints; after adoption, `jk_dev` and both household databases were backed up again, and each household archive passed `npm run tenancy -- restore --file …` (`identityOk`, `countsMatch`, 0 superuser-owned objects). The archives are in `D:\jk-backups\2026-12-15-closure\` (owner-only access); keep them until the owner accepts the application.
