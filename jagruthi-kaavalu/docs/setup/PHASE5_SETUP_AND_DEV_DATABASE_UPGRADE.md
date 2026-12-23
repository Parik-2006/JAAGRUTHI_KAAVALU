# Phase 5: development database upgrade, Web Push, PWA and offline guide

This guide consolidates four topics: the Phase 5 development database upgrade, local Web Push setup, PWA
installation and the offline guide.

Commands are Windows PowerShell, run from the repository folder. **Never run `npm run db:reset` on
`jk_dev`**: it erases development data.

## 1. Where `jk_dev` stands (checked read-only on 8 December 2026)

| Fact | Value |
|---|---|
| Latest migration applied | `20261129000005_simulation_heartbeat.sql` (Phase 1) |
| Rows | 2 households, 5 profiles, 0 alerts, 0 readings |
| Phase 5 effect on it | none. Phase 5 never connected to `jk_dev` except for this read-only check. |

Adopting Phase 5 on `jk_dev` therefore means applying every forward migration from Phase 2 to Phase 5 in
one go. Each migration is forward-only and non-destructive. Phase 5's own migration
(`20261207000016_phase5_household_safety.sql`) adds:
- one table, `incident_responses`;
- three columns on `notification_logs` (`attempts`, `next_attempt_at`, `last_attempt_at`);
- two columns on `user_preferences` (`notify_info`, `notify_connectivity`, both default `true`);
- four functions: `record_incident_response`, `household_readiness` and `platform_safety_readiness`, plus
  a replacement `household_timeline` view.

## 2. One-time upgrade of `jk_dev` (separately authorised: you run it)

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
# Stage 0 — stop `npm run dev` and any worker, then back up
New-Item -ItemType Directory -Force "D:\jk-backups" | Out-Null
pg_dump -U postgres -Fc -d jk_dev -f "D:\jk-backups\jk_dev-before-phase5.dump"

# Stage 1 — forward migrations 0006 … 0016 (shared tenancy mode; households stay where they are)
npm run db:migrate

# Stage 2 — only if you use the restricted logins introduced in Phase 4 (see PHASE4_DEV_DATABASE_UPGRADE.md)
npm run db:roles -- --apply --generate
```

`npm run db:migrate` applies only migrations that are not yet recorded in `jk_meta.migrations`, so it is
safe to re-run.

Optional, only if you already moved households into their own databases (`TENANCY_MODE=database`, Phase
4.5). Each household database moves from schema version 1 to 2 (`supabase/tenant/0002_phase5_incident_responses.sql`):

```powershell
npm run tenancy -- status
npm run tenancy -- migrate --all
```

- A household database that fails stays `upgrade_required`. Its members see "household database
  unavailable", never another household's data.
- Moving `jk_dev`'s households into separate databases is the Phase 4.5 procedure
  ([PHASE4_5_DEV_DATABASE_UPGRADE.md](PHASE4_5_DEV_DATABASE_UPGRADE.md)). It is **not** required for Phase 5.

**Rollback.** Stop the server, then restore the dump into a new database and point `DATABASE_URL` at it:

```powershell
createdb -U postgres jk_dev_restored
pg_restore -U postgres -d jk_dev_restored "D:\jk-backups\jk_dev-before-phase5.dump"
```

## 3. Daily start

```powershell
cd "P:\5TH SEM MAIN EL\jagruthi-kaavalu"
npm run dev                                   # http://localhost:3000 (service worker disabled in development)
# or, to try the service worker and offline guide:
npm run build; npm run start                  # http://localhost:3000
```

Background maintenance. Each is optional and runs in its own terminal:

```powershell
npm run notifications:retry -- --watch        # retries transient push failures every 30 s (needs VAPID keys)
npm run tenancy -- worker                     # database tenancy mode only (Phase 4.5)
```

## 4. Web Push locally (optional; free; no paid service)

```powershell
npm run vapid                                 # prints NEXT_PUBLIC_VAPID_PUBLIC_KEY=… and VAPID_PRIVATE_KEY=…
```

- Copy the two lines into `.env.local`, which must never be committed, and set `VAPID_SUBJECT` to a
  `mailto:` address you control. Then restart the server.
- Profile → Notifications should then show "Server: Push is configured". Press "Allow alerts on this
  browser" and allow the permission, then press "Send a test notification".
- A test reaches only your own registered browsers. Browser push services (FCM, Mozilla, Apple, Windows)
  are free for this use. They need internet access from the server.
- Push is best-effort. Silent mode, Do Not Disturb, Focus and battery saver can delay or hide it.
  In-app alerts never depend on it.

**Not done in Phase 5 (needs your separate authorisation):** configuring live keys on a hosted deployment,
and sending to real recipients.

## 5. PWA installation and the offline guide

- **Install.** Profile → "Install the app":
  - Chromium browsers show an "Install app" button.
  - On iPhone or iPad: Share → Add to Home Screen.
  - The card says "Installed: you are using the app from your home screen." when the app runs standalone.
    Installing is optional.
- **Offline guide.** Help → "Offline safety guide" shows whether this phone has the guide cached. To
  check it in a production build:
  1. Open the app once while online.
  2. In DevTools → Application → Service Workers, tick "Offline", or switch the phone to aeroplane mode.
  3. Open any page.
  4. You should see the guide in the app's language (English, ಕನ್ನಡ or हिन्दी), with the leave-first
     message, the leak steps and tap-to-call numbers 1906, 112, 101 and 108. It shows no device status.
- **Cache.** The service worker cache is `jk-shell-v4`; older caches are deleted on activation.

## 6. Trying Phase 5 with virtual devices (no hardware, no gas)

```powershell
npm run db:seed        # only on a fresh database: the demo accounts listed in the README "Demo script"
npm run dev
```

1. Sign in as `admin@jk.local` (seeded household administrator) and open **Safety & Help → Practice**.
2. Run a guided scenario. Nothing real is used.
3. Start a virtual-device mission ("Spot a simulated warning") to see the emergency screen in practice mode.
4. "YES, SHUT OFF GAS" on a virtual device closes only a simulated valve.
5. Then try **Alerts** → the incident → "Incident details and timeline", **History** (filters),
   **Safety & Help** (checklist), **Profile** (notifications, accessibility, install) and **Manage**
   (readiness and coordination).

System administrator pages (`/system/...`) need an account listed in `SYSTEM_ADMIN_EMAILS` when
`npm run db:seed` ran. **Phase 5 readiness totals:** `/system/notifications`.

**Hardware.** Physical ESP32 testing and any real valve actuation need separate authorisation and a
supervised setup ([../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md](../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md)).
Never release LPG or another combustible gas to test the system.
