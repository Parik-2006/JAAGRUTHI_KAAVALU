# Upgrading your development database to Phase 2 (non-destructive)

Phase 2 adds one forward migration, `supabase/migrations/20261129000006_phase2_household_security.sql`, plus idempotent additions to the local auth shim (`local_auth.sessions`, `local_auth.credentials.password_changed_at`). Nothing is dropped or reset.

## Steps

1. Stop `npm run dev` if it is running.
2. Apply the migration to the database named in `DATABASE_URL` (`jk_dev`):

   ```powershell
   npm run db:migrate
   ```

   This applies only migrations that are not yet recorded in `jk_meta.migrations`. Running it again does nothing.
3. Start the app again:

   ```powershell
   npm run dev
   ```

4. **Sign in again.** Phase 2 replaces the stateless session cookie with server-side sessions, so earlier cookies are no longer accepted. Your account, password, household and data are unchanged.

**Never** run `npm run db:reset` against `jk_dev`: it drops and recreates the schema.

## What the migration does to existing data

| Change | Effect on existing rows |
|---|---|
| `household_members.occupies_seat` | Members become `true`; existing administrators stay `false` ("manage only"), so households valid under the old rules stay valid |
| `households.archived_at` | `null` for every household |
| `household_invitations.revoked_at`, `revoked_by`, `regenerated_at` | `null` |
| New table `household_admin_transfers` | Empty |
| Triggers: member cap, append-only audit, device-household consistency | Apply to future writes only; existing rows are not rewritten |
| Capacity review | A `NOTICE` lists any household already over the new limits. Nothing is deleted. |

**Verified before writing this (read-only, counts only):**

- `jk_dev` has 2 households and 4 memberships.
- No household has more than one administrator, more than 3 members or more than 4 accounts.
- 5 migrations are applied.

The same upgrade was tested on a throwaway database (`jk_upgrade`) holding Phase 1.1 data, in `tests/integration/migration-upgrade.test.ts`.

**Password hashes** are upgraded automatically (scrypt N=2^14 → 2^16) the next time each person signs in.
