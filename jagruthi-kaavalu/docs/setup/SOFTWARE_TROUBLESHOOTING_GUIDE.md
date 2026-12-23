# Software troubleshooting guide

Symptoms seen during development and testing, with the cause and the fix. Error codes are the `error.code` values returned by the API (also shown on screen where relevant).

## Starting and signing in

| Symptom | Cause | Fix |
|---|---|---|
| `npm run dev` page shows a database error | PostgreSQL service stopped, or wrong `DATABASE_URL` | `Get-Service postgresql*`, `Start-Service postgresql-x64-16`; check `.env.local` |
| Pages after an upgrade fail with "relation … does not exist" | migrations not applied | stop the server, `npm run db:migrate`, start again |
| "Too many attempts" when signing in | per-account or per-source rate limit (15 min window). A browser that signed in successfully before gets its own bucket (known-device cookie, Phase 5.1), so failures from elsewhere do not lock it out | wait for the window; check `TRUST_PROXY` only if behind a proxy |
| Signed out on every page | `SESSION_SECRET` changed, or cookies blocked for localhost | keep `SESSION_SECRET` stable; allow cookies |
| UI changes do not appear in `npm run start` | old service worker cache | hard reload; development (`npm run dev`) unregisters leftover workers automatically |
| `.env.local` values ignored after `npm run vapid >> .env.local` | PowerShell 5.1 wrote UTF-16 | rewrite the file as UTF-8; copy the two VAPID lines by hand |

## Household data and tenancy (database mode)

| Symptom / code | Cause | Fix |
|---|---|---|
| "Your household is being set up" / `TENANT_NOT_READY` (503) | household database pending or provisioning failed | run the worker (`npm run tenancy -- worker`) or `npm run tenancy -- provision <household-id>`; check `npm run tenancy -- status` |
| "Household data is being upgraded" / `TENANT_UPGRADE_REQUIRED` | household schema behind the application | `npm run tenancy -- migrate <household-id>` or `--all` |
| "Household data temporarily unavailable" / `TENANT_UNAVAILABLE` | the household database refuses connections (stopped, closed for maintenance, wrong credentials) | check PostgreSQL; `npm run tenancy -- status`; if credentials were lost, `npm run tenancy -- rotate <id>`. Other households keep working |
| `TENANCY_MODE_MISMATCH` (503) | `.env.local` `TENANCY_MODE` differs from the control plane's mode | correct `.env.local`; never change the mode without the cutover procedure |
| `TENANT_SECRET_INVALID` | encryption key missing from `TENANT_SECRET_KEYS` or ciphertext damaged | restore the key; otherwise `npm run tenancy -- rotate <id>` |
| `TENANT_POOL_SATURATED` | too many simultaneous household transactions in one process | wait and retry; see the limits in `PHASE4_5_TENANCY_SETUP.md` §6 |
| CLI: `refused for protected database "jk_dev"` | deliberate guard | only during the owner-approved adoption: `TENANCY_ALLOW_PROTECTED=jk_dev` |
| Server log shows `TENANT_*` errors from several `/app` pages at once | Next.js renders the layout and the page concurrently; the layout shows the household-data state, the page's own read is refused before any connection | expected; nothing is read from another database |

These states never show an all-clear, never read the shared database instead, and keep the leave-first guidance and the 1906 call link visible.

## Analytics, reports, notifications

| Symptom | Cause | Fix |
|---|---|---|
| 7/30-day analytics slow, "summaries out of date" on System health | rollup worker not running | `npm run analytics:rollup` (shared) or `npm run tenancy -- rollup` (database mode) |
| Push says "not configured" | no VAPID keys | optional: `npm run vapid`, copy the lines into `.env.local`, restart |
| Push accepted but nothing on the phone | the phone or browser held or hid it (battery saver, permission) | expected limitation; in-app alerts remain the reference |
| Print report opens blank sections | analytics period without data | choose a period with readings; empty states are labelled |

## Tests

| Symptom | Cause | Fix |
|---|---|---|
| e2e: element matched twice, one hidden | React streaming reveal: a hidden copy exists briefly | use `streamSettled(page)` from `tests/e2e/helpers.ts` before strict locators (never on emergency assertions without checking visibility) |
| e2e: `read ECONNRESET` on an API call after a long step | cause not established (seen once in the Phase 5.1 regression, in `phase2-ui.spec.ts` at sign-in; the same group passed 21 of 21 when run again, and no server error appeared in that run's output, which includes the web server's error stream). A connection closed while idle is one possible explanation, not a proven one. | rerun the group; if it repeats, keep the server log and report it |
| Laptop runs out of memory during tests | several browsers or servers at once | `--workers=1`, one suite at a time, stop `npm run dev` |
| `npm test` fails to connect | `TEST_DATABASE_URL` missing | set it to `jk_test` (never `jk_dev`) |
| Test logins (`jk_app_test`, `jk_app_e2e`, `jk_*_t45`) left with LOGIN after an aborted run | teardown did not run | the next run's teardown disables them; or `ALTER ROLE <name> NOLOGIN PASSWORD NULL` |
