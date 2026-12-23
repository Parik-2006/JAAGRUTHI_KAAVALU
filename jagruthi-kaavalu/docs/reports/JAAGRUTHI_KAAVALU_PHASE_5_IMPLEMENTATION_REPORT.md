# Jaagruthi Kaavalu: Phase 5 implementation report

**Intelligent, explainable, privacy-preserving household safety experience for ordinary family members**

| | |
|---|---|
| Branch | `feature/phase-5-intelligent-household-safety` |
| Started from | `0bff047`, the head of `feature/phase-4-5-physical-household-tenancy` |
| Final verified code commit | `50d695e` |
| Nature of the project | An academic prototype, not certified gas-safety equipment |
| Not done | Nothing was pushed, merged or deployed. Phase 6 was not started. |
| `jk_dev` | Only read, with two read-only inventory queries. No migration was applied to it and no data was changed. |
| Test data | Every test, screenshot and benchmark used isolated databases (`jk_test`, `jk_e2e`, `jk45_*`, `jk_tt_*`) and synthetic fixtures. |

## Reading guide

| Term | Meaning in this report |
|---|---|
| Implemented | The code exists on the branch. |
| Verified | An automated test ran **on the final code** and passed. Interrupted or earlier-commit runs are never counted. |
| Not verified | Implemented but not exercised, for example live Web Push to a real phone, or physical hardware. |
| Synthetic | Fictional fixtures created by a test. Screenshots carry a "Synthetic demonstration" label. |

Supporting documents (consolidated, so the same material is not repeated):
- [HOUSEHOLD_SAFETY_ARCHITECTURE.md](../architecture/HOUSEHOLD_SAFETY_ARCHITECTURE.md): data flow, incident lifecycle, emergency interface, command lifecycle, family coordination, practice isolation, offline behaviour, PWA, tenant-aware access, administrator integration (all Mermaid diagrams).
- [HOUSEHOLD_STATUS_ENGINE.md](../architecture/HOUSEHOLD_STATUS_ENGINE.md): status definitions, dimensions and precedence.
- [NOTIFICATION_LIFECYCLE.md](../architecture/NOTIFICATION_LIFECYCLE.md): processing, retry, subscription lifecycle, notification centre.
- [HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md](../security/HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md): authorization matrix, notification privacy, emergency-command authorization, small-cohort suppression.
- [PHASE5_SETUP_AND_DEV_DATABASE_UPGRADE.md](../setup/PHASE5_SETUP_AND_DEV_DATABASE_UPGRADE.md): `jk_dev` upgrade, Web Push locally, PWA and offline guide, trying Phase 5.
- [PROTOTYPE_SAFETY_LIMITATIONS.md](../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md).
- [EMERGENCY_PRACTICE_METHODOLOGY.md](../research/EMERGENCY_PRACTICE_METHODOLOGY.md).
- Benchmark data: [phase5-household-benchmark.json](../database/benchmarks/phase5-household-benchmark.json).
- Screenshots: [screenshots/phase-5/](screenshots/phase-5/), 45 PNG files.

---

## 1. Executive summary

Phase 5 rebuilds the **normal user's** experience around one question: *what is happening at home, how sure
can I be, and what should I do?* It does this without inventing data, scores or guarantees.

**Status and Home**
- A pure status engine separates five things: what the device's evidence supports, recorded incidents,
  whether this phone can refresh, the gas-supply report, and provenance (physical, device test, practice,
  demonstration).
- A headline follows a fixed precedence: a genuine possible leak is never hidden.
- Home shows four freshness facts separately, an always-present emergency-actions card, readiness counts
  and rule-based next steps.

**Emergency and shut-off**
- The emergency screen leads with "leave first". It has no looping animation and no automatic call (a
  `tel:1906` link the person taps).
- Its "seen" button is explicitly not "resolved".
- The shut-off is shown as a request whose stage is reported honestly, from accepted through the device
  report to failed, expired or unconfirmed. An offline tap says "not sent" and nothing is queued.
- There is no remote reopening, and the actuation logic is unchanged.

**Family and notifications**
- Self-reported statuses: seen, outside, needs assistance. They are append-only, audited, never collect
  location, and reach only the household.
- Web Push gained an SSRF allow-list, bounded retries (3 attempts), per-category preferences and a
  self-test. Profile shows each readiness fact separately. Permission is never requested automatically.

**History, learning and offline**
- History has filters and recorded timelines, and the activity summary shows counts only, with no
  percentage or score.
- Six guided practice scenarios use fictional screens and an inert call button. A genuine incident
  interrupts them.
- An 8-item personal preparedness checklist.
- An offline guide in English, Kannada and Hindi, precached by service worker v4 with the script fonts.
- Install guidance and a reduced-motion preference.
- The tours were updated in all three languages.

**Administrators**
- Household administrators see readiness and per-incident coordination counts.
- System administrators see platform totals, with counts from 1 to 4 hidden.
- Household data stays in the household database in Phase 4.5 database mode: tenant schema version 2.

**Verification on the final code:** lint and typecheck clean; production build succeeded; `npm test` 400/400; production browser
suite 86/86 in four sequential single-worker groups, with group 3 passed twice in a row; cold-dev browser
5/5; firmware parity passed; Python 6/6; contrast 33/33; `npm audit` 0 vulnerabilities. `jk_dev` was
unchanged and no test login can sign in (§46–§58).

The full regression run found **seven genuine defects**, and all were fixed:
1. an accessibility regression;
2. an intermittent hydration error;
3. a shut-off stage conveyed by colour only;
4. a "requested in N seconds" time;
5. a Close label mismatch;
6. a pre-existing emergency banner that covered the header;
7. an oversized font precache.

It also found the same **test race in five places**, caused by React 19.3's batched Suspense reveal:
`phase2-ui`, both navigations of a `phase3-1-layout` test, `phase4-system`, and the Phase 5 spec and
screenshot harness. These were fixed in the tests without weakening any assertion, and a new test shows
the duplicate is never rendered to the user (§47).

## 2. Starting repository state

**Branches and commits**
- Phase 4.5 was on `feature/phase-4-5-physical-household-tenancy` at `0bff047` (3 December 2026).
- The working tree held Phase 4.5 files that had never been committed: benchmark and screenshot scripts,
  a harness reload, the draft Phase 4.5 report and benchmark JSON.
- P5-01 committed them unchanged as `f3e7a37` ("Phase 4.5 carry-over"), so that Phase 5 starts from a
  clean, recorded state. Phase 5 work then began on the new branch.

**Stack:** Next.js 15.5.29, React 19.3.1, next-intl 4, TypeScript, Tailwind CSS 4, PostgreSQL through
`postgres`, zod 4, web-push, driver.js, Playwright and Vitest.

## 3. Actual Phase 4.5 implementation status

**Implemented and tested on its branch**
- Phase 4.5 database-per-household tenancy: control plane, tenant router, provisioning, credentials,
  legacy migration and backup/restore.
- Phase 5 relies on it, and re-ran the 48 tenancy tests (all passing on the final code, §46).

**Incomplete**
- The committed Phase 4.5 report is a **draft**: it still contains 23 unfilled `⟪…⟫` placeholders in
  its final-results sections (test results, benchmark tables, task table, commands).
- Phase 5 did **not** fill them, because those numbers belong to Phase 4.5 runs that are not reproduced
  here. This is recorded rather than hidden.
- It also links to `docs/database/TENANT_PERFORMANCE_BENCHMARKS.md`, which was never written. Phase 5
  pointed the documentation index at the Phase 4.5 benchmark data that does exist,
  `database/benchmarks/phase4-5-tenancy-benchmark.json`, and left the Phase 4.5 report as found.

**Not done**
- `jk_dev` was never adopted to Phase 4.5. It is still at the Phase 1 schema (§58).

## 4. Previous-phase baseline

Measured at `f3e7a37`, before any Phase 5 change (P5-01):

| Check | Result |
|---|---|
| Lint, typecheck | clean |
| `npm test` (unit + integration + tenancy) | 360 / 360 passed |
| Production build | succeeded |
| `npx playwright test` (production) | 71 passed, 4 skipped (screenshot specs gated by `SHOTS=1`), 22.6 min |

## 5. Normal-user architecture

- **Navigation.** The five sections are unchanged: Home, Alerts, History, Safety & Help, Profile.
  Practice is reached from Safety & Help.
- **One poller per tab.** `StatusProvider` polls `/api/household/status` every 4 s and shares the result
  with Home, Alerts, the navigation marker and the emergency screen.
- **Server rendering.** Pages render on the server with the first status. The provider seeds its clocks
  from the payload's `serverTime`, so server and browser HTML match.
- **Pure domain modules** under `src/lib/domain/`, all unit-tested in `tests/unit/phase5-domain.test.ts`:
  - `household-status.ts`, the status engine;
  - `command.ts`, the shut-off stages;
  - `recommendations.ts`;
  - `preparedness.ts`, the checklist;
  - `practice.ts`;
  - `push.ts`.
- **Server services:** `services/incidents.ts` (responses, detail, readiness, coordination, activity
  summary) and `services/notifications.ts` (send, retry, test, state).

## 6. Home dashboard improvements

The order reflects what a family member needs first:
1. household name and provenance badge;
2. **status headline** (§8–9);
3. **emergency actions**, which are always present, including while loading: a leave-first line, the
   shut-off request, `tel:1906` and "Do this now";
4. **device overview**: last device contact, last valid gas reading, this phone's last refresh, gas supply
   (last report), plus temperature and humidity as reported;
5. the latest important incident;
6. **household readiness**: members, my checklist, my practice;
7. **suggested next steps** (§25).

No gas number, percentage or score appears. The tour was updated to 7 steps, with targets `home-0` to
`home-6`.

## 7. Real-time monitoring architecture

Polling is used, not WebSockets: it is free, works behind every proxy, and is enough at a 4 s interval.

`usePoll` rules:
- one request in flight;
- a sequence guard, so an older response never overwrites a newer one;
- abort on unmount;
- back-off ×2 up to 30 s on failure, then back to normal;
- immediate refresh on visibility, focus and `online`;
- stop on 401/403/404;
- the last good value is kept, together with its age and the error.

A refresh older than 45 s is treated as "cannot refresh" (`APP_FRESH_MS`). Polling cost per open phone is
900 requests per hour; the measured status-endpoint cost is in §44.

## 8. Monitoring status definitions

The definitions, and what each state does **not** mean, are in
[HOUSEHOLD_STATUS_ENGINE.md](../architecture/HOUSEHOLD_STATUS_ENGINE.md#definitions-shown-to-people).

Key rules:
- "Monitoring active" requires fresh data from a reachable server, a device that reported recently and
  valid sensors. Even then the text says sensors are experimental and do not guarantee safety.
- "Offline" means the last contact is older than max(90 s, 3 × the upload interval).
- Application states (browser offline, server unavailable, household database unavailable, session
  expired, access removed) come from the phone's own failed request.

## 9. Status precedence rules

From highest to lowest:
1. a genuine unresolved possible leak;
2. this phone cannot refresh;
3. a practice possible leak;
4. the server state (shut-off states → offline → sensor fault → unavailable → warming up → no warning);
5. a practice run with no incident.

The rationale and a flow diagram are in the status-engine document. Precedence is unit-tested, for
example that a genuine leak beats a practice leak and a browser-offline state.

## 10. Emergency incident interface

`EmergencyOverlay`:
- `role=alertdialog`;
- the leave-first banner first;
- what was recorded (time, device, "the app cannot see your kitchen");
- six "Do this now" steps and `tel:1906`;
- the shut-off request with its lifecycle;
- optional family responses with counts;
- a link to details and the timeline.

**Closing** minimises it to a banner that stays until the incident is resolved. The banner has its own
row, so the header stays usable (fixed in verification).

**Genuine incidents**
- They set `documentElement.dataset.emergency`, and guided tours and practice stand aside.
- They take precedence over practice incidents.
- Physical genuine incidents trigger a short vibration where supported.

**No looping animation.** `.pulse-danger` plays once, and `phase5.spec` asserts that no element in the
dialog has an infinite animation (spinners excepted).

## 11. Gas shut-off command lifecycle

**Database lifecycle (unchanged).** It is idempotent and serialised per device, with a 2-minute deadline:
REQUESTED → AUTHORIZED → QUEUED → DELIVERED → EXECUTED → ACKNOWLEDGED, with FAILED, EXPIRED or
UNCONFIRMED as other final states.

**Phase 5 changes:**
- **Honest display.** The stage is mapped in `command.ts`. Each step reads as done, current or not yet,
  including to screen readers.
- **Deadlines.** A command past its deadline is shown as EXPIRED, and a delivered one as UNCONFIRMED.
- **Offline tap.** It is not sent and nothing is queued on the phone. `phase5.spec` asserts that no
  command row appears.
- **Outcome wording.**
  - Physical device: "no valve position sensor… does not prove the gas is physically off".
  - Virtual device: "Simulation: virtual valve closed."
  - Failure: "Do not assume the gas is off… call 1906 from outside."

See the [lifecycle diagram](../architecture/HOUSEHOLD_SAFETY_ARCHITECTURE.md#4-gas-shut-off-command-lifecycle).

## 12. Physical actuation limitations

Firmware and actuation are unchanged. There is no position sensor. The valve hardware is not validated
for gas service (`valve_hardware_validated = false`). There is no remote reopening. The full list is in
[PROTOTYPE_SAFETY_LIMITATIONS.md](../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md).

## 13. Authoritative emergency guidance sources

The leak steps summarise consumer LPG safety guidance from:
- the **Ministry of Petroleum and Natural Gas**;
- the public-sector oil companies (IndianOil, Bharat Gas, HP Gas).

The numbers given:
- **1906**: the 24×7 LPG emergency helpline launched by the Ministry on 1 January 2016;
- **112**: India's single emergency number (ERSS);
- **101**: fire;
- **108**: ambulance; in Karnataka, Arogya Kavacha.

The Help page shows these sources with the review date (December 2026). The same steps appear on Help,
the emergency screen, the offline guide and practice.

**No new medical or gas-handling instruction was invented.** The guidance has not been reviewed by any
authority or expert. The Kannada and Hindi safety text has **not** been reviewed by native speakers: it is
flagged for that review.

## 14. Family coordination architecture

**Data model**
- `incident_responses` is household data and append-only.
- `record_incident_response(alert, status)` is a SECURITY DEFINER function. It checks membership and that
  the incident is active, writes "seen" to `alert_acknowledgements` once, and returns `recorded` or
  `unchanged`.

**Where it shows**
- Members see each person's latest status on the incident page.
- The overlay shows counts.
- Administrators see coordination counts on Manage.

See the [diagram](../architecture/HOUSEHOLD_SAFETY_ARCHITECTURE.md#5-family-coordination).

## 15. Self-reported response limitations

All responses are self-reported:
- **No location** is collected.
- "Outside" proves nothing about where someone is.
- "Needs assistance" contacts **no one** outside the household.
- "Seen" does not mean the leak has stopped, the gas is off or anyone is safe.

The screen states these points, and practice scenario 6 teaches them.

## 16. Notification infrastructure

| Feature | Implementation |
|---|---|
| Push service | `web-push` with VAPID, already a dependency; free browser push services |
| SSRF allow-list | Only browser push hosts over HTTPS without a port or credentials. `PUSH_ENDPOINT_EXTRA_HOSTS` allows a private service. |
| Retry | Bounded: 3 attempts in total, back-off 30 s then 2 min |
| Expiry | 404/410 revokes the subscription, and 5 consecutive failures revoke it |
| Preferences | Categories (critical, warning, connectivity, info). Critical and warning are always attempted while push is on. |
| Self-test | `POST /api/me/push/test` sends only to the person's own subscriptions |
| Tests | The sender is mocked (`setPushSenderForTests`); no test contacts a real service |

See [NOTIFICATION_LIFECYCLE.md](../architecture/NOTIFICATION_LIFECYCLE.md).

## 17. Notification lifecycle

1. An in-app row is written for every member.
2. For each person, the push row is one of:
   - **skipped**, with a reason: practice, disabled, category, not configured, or no allowed subscription;
   - **sent**, meaning accepted by the push service;
   - **queued**, for a transient failure;
   - **failed**.
3. There is one push row per (alert, person), so nothing is sent twice.

Diagram: NOTIFICATION_LIFECYCLE.md §1.

## 18. Retry mechanism

- **Columns.** `notification_logs.attempts`, `next_attempt_at` and `last_attempt_at` were added in both
  the shared and the household schema, with an index on due rows.
- **Runners.** `processPushRetries()` runs from `npm run notifications:retry` (once, or `--watch` every
  30 s) and from `/api/cron/offline-check`.
- **Re-checks before each retry.** The incident must still be active, the recipient must still be a
  member, and their preferences must still allow it.
- **Verification.** Integration tests check: a retry ends in `failed` after 3 attempts; a removed member
  is not retried; 410 revokes.

## 19. Notification privacy

- **Lock-screen payload.** Generic wording in the person's language plus a link. No household name,
  readings, device identifier or other names.
- **Subscriptions.** Endpoints and keys are person data in the control plane and are never returned to
  the browser.
- **Private key.** The VAPID private key stays on the server.
- **Leaving.** Sign-out and leaving the household unregister this browser first.

Details: [HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md](../security/HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md#3-notification-privacy).

## 20. Browser permission handling

Permission is requested **only** when the person presses "Allow alerts on this browser".

Profile shows each of these separately:
- browser support;
- permission (default, granted, denied);
- server configuration;
- this browser's registration;
- the number of browsers on the account;
- the last time the push service accepted a notification.

"Denied" shows help for the browser's site settings, with no repeated prompt. `phase5.spec` asserts that
the Profile page loads without granting or requesting permission.

## 21. In-app notification centre

`/app/alerts`:
- active incidents first;
- filters: all, urgent, warnings, device, resolved, practice;
- a "Not yet seen by you" badge;
- "Load more" (40 per page, 10–200 per request);
- a link to each incident's detail page.

The filter logic (`matchesFilter`) is exported and tested in the browser.

## 22. Incident history

`/app/history`:
- recorded activity summary (§24);
- range filter (24 h, 7 d, month), category filter and source filter (real or practice);
- timeline entries link to `/app/alerts/<id>`.

Filtering happens in SQL (`timeline(user, days, {category, source})`), not in the browser.

## 23. Incident timelines

`/app/alerts/[id]` shows the recorded events only:
- start and end;
- acknowledgements;
- self-reported responses;
- command timestamps;
- notification outcomes by channel.

It says: "Only events stored by the system are shown. A gap means nothing was recorded, not that nothing
happened." Another household's incident, or an unknown id, returns 404.

## 24. Household activity summary

`activitySummary(user)` returns counts for the last 7 days:
- genuine incidents;
- practice incidents;
- monitoring interruptions;
- active incidents I have not seen;
- my practice completions.

It is **not** a safety percentage or score. The page says "Zero recorded incidents does not mean there was
no leak", and `phase5.spec` asserts that no "%" appears.

## 25. Explainable recommendation rules

`recommend()` is deterministic, shows at most 4 items, and each rule fires on one recorded fact:
- urgent incident;
- shut-off not completed;
- household database unavailable / cannot refresh;
- no device / device offline / no valid readings / sensor fault / warming up;
- stale valve report;
- push not configured / browser notifications off;
- members without push;
- repeated interruptions (3 or more in 7 days);
- checklist incomplete;
- no practice.

Each item explains why it is shown and links to where to act. There is no ML, no external AI and no
probability. Unit-tested.

## 26. Practice scenario architecture

Six scenarios, three steps each (situation, decide, learn):
- fixtures are in `practice.ts`;
- each answer gets explanatory feedback;
- "Next" is enabled only on the safest answer;
- completion is stored per person as `practice.<id>`.

See [EMERGENCY_PRACTICE_METHODOLOGY.md](../research/EMERGENCY_PRACTICE_METHODOLOGY.md). The Phase 1
virtual-device missions remain alongside.

## 27. Practice safety boundaries

- A permanent "nothing here is real" banner.
- A dashed "Simulated screen" frame.
- An inert, disabled call button, with no `tel:` link.
- No alert, command or notification is created (checked against the database in `phase5.spec`).
- Practice is interrupted by a genuine incident (tested).
- Virtual-device practice alerts are never pushed, and a database trigger enforces virtual-only
  simulation.

## 28. Preparedness checklist

Eight personal items:
- emergency contacts;
- leak steps;
- leaving safely;
- prototype limits;
- family on the app;
- notifications;
- practice;
- what a shut-off request means.

Details:
- Each item links to where to learn it. Items use `role=checkbox` buttons with a progress line and a
  reset.
- Progress is stored per person (`checklist.<key>`), persists across reloads (tested) and survives
  "reset tutorials".
- It is described as learning progress, never as "household safe".

## 29. Multilingual offline guidance

`/offline` is static and embeds English, Kannada and Hindi:
- the leave-first message;
- seven leak steps;
- the numbers 1906, 112, 101 and 108 as `tel:` links;
- sources.

The language follows the app's language cookie and can be switched on the page. It shows no device
status. `phase5.spec` verifies all three languages, and offline navigation serving the Kannada guide.

## 30. Service worker caching strategy

`public/sw.js`, cache `jk-shell-v4`:
- **install** precaches `/offline`, icons, the logo, the manifest and the page's `_next/static` JS and
  CSS;
- **Phase 5 addition:** it parses the precached CSS for `url(...)` and caches only the WOFF2 fonts for
  Latin, Devanagari and Kannada (18 files, about 0.56 MB). The first version would have cached all 84
  subsets; this was fixed in verification;
- **activate** deletes older caches;
- **navigation** falls back to `/offline`;
- the push and notification-click handlers are unchanged.

`phase5.spec` verifies:
- the old cache is removed;
- `/offline` is cached;
- the Kannada and Devanagari fonts are cached;
- no Cyrillic, Greek or Vietnamese subsets are cached;
- offline navigation is served.

## 31. PWA installation experience

`lib/client/install.ts` captures `beforeinstallprompt` and drives the Profile Install card:
- an "Install app" button where offered (Chromium);
- a platform hint for iOS Safari (Share → Add to Home Screen);
- an "Installed" state when standalone.

Installation is optional.

## 32. Elderly-friendly design

- Plain-language headlines that say what a state does *not* mean.
- Large primary actions (shut-off 56–64 px tall).
- One emergency layout everywhere.
- No jargon on Home: no ADC values or protocol terms.
- The larger-text preference (existing) and a new reduced-motion preference.
- No flashing.
- Consistent "leave first" wording.
- The same tap-to-call numbers on Help, the emergency screen and offline.

## 33. Accessibility

- axe (WCAG 2.2 A/AA) runs on all household and administrator pages (existing suite) and on the new Home
  (`phase5.spec`).
- Phase 5 fixed one regression it had introduced: icons inside `<dl>` (`definition-list`, serious).
- `aria-current="step"` and text states on the shut-off lifecycle.
- The Close label starts with its visible text (WCAG 2.5.3).
- `role=radiogroup` and `role=radio` in practice; `role=checkbox` in the checklist.
- `aria-live` on feedback and the command stage.
- A pressed response stays legible.
- Focus management in the dialog.

Results: §51.

## 34. Profile improvements

Sections:
- notification readiness and actions (§20) with category switches;
- language (existing);
- accessibility (larger text, reduced motion);
- privacy statements (no location, what is shared with whom);
- install guidance;
- account and security (existing sign-out, now unregistering push first);
- the app version.

The tour was updated to 5 steps.

## 35. Security and privacy

See [HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md](../security/HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md).

Highlights:
- Every new write path is a SECURITY DEFINER database function that re-checks membership and state.
- The administrator-only coordination check is explicit, because `adminOnly` is enforced only in database
  mode (found and fixed in Phase 5).
- The SSRF allow-list on push endpoints.
- The new audit actions `alert.acknowledge` and `incident.response`.
- The system-administrator view is aggregate-only, with small-cohort suppression.
- No location data.
- No secrets in the client.

## 36. Tutorial implementation

**Tours**, in all three languages:

| Tour | Steps |
|---|---|
| Home | 7 |
| Alerts | 4 |
| History | 3 |
| Help | 4 |
| Profile | 5 |
| Practice | 3 (new) |

**Behaviour**
- Tours are skipped while a genuine emergency is open or minimised (`Tour.tsx` gate). `phase5.spec`
  asserts no popover appears during an emergency even when the Home tour is not completed.
- A missing target falls back to a centred card.
- Resetting tutorials keeps checklist and practice progress (integration test).

## 37. Household administrator integration

`/app/manage` gains a **readiness and coordination** section (`admin-readiness`):
- members;
- browsers registered for push;
- members who practised;
- checklist progress counts;
- for each recent genuine incident: acknowledgements, minutes to the first acknowledgement, outside and
  needs-assistance counts, and push sent, failed and skipped.

It shows counts only, with the note "Counts only". It is administrator-only (integration test).

## 38. System administrator integration

`/system/notifications` gains "Safety readiness (platform totals)":
- people with push;
- active subscriptions;
- people who practised;
- practice completions;
- people who started the checklist.

It comes from one control-plane function, with no household identity. Values from 1 to 4 are shown as
"fewer than 5". Covered by integration and browser tests, including that a member is redirected away.

## 39. Database schema changes

| Object | Kind | Ownership |
|---|---|---|
| `incident_responses` (id, household_id, alert_id, user_id, status ∈ acknowledged/outside/needs_assistance, is_simulation, created_at) | New table, RLS | Household data |
| `notification_logs.attempts`, `next_attempt_at`, `last_attempt_at`, plus a partial index on due rows | New columns | Household data |
| `user_preferences.notify_info`, `notify_connectivity` (default true) | New columns | Person (control plane) |
| `record_incident_response`, `household_readiness`, `platform_safety_readiness` | New functions (SECURITY DEFINER, `search_path` pinned) | — |
| `household_timeline` | View replaced (adds responses; `security_invoker`) | — |
| `jk_tenant.bind_identity` | Replaced, to also pin `incident_responses` | Household database |
| Checklist and practice progress | **No new table**: `tutorial_progress` keys `checklist.*` and `practice.*` | Person |

## 40. Database migration strategy

- **Forward-only and non-destructive.** `ADD COLUMN IF NOT EXISTS` with defaults, `CREATE TABLE IF NOT
  EXISTS`, `CREATE OR REPLACE`. No historical migration was edited.
- **Shared mode:** `supabase/migrations/20261207000016_phase5_household_safety.sql`.
- **Database mode:** `supabase/tenant/0002_phase5_incident_responses.sql`, applied per household by
  `npm run tenancy -- migrate --all`. `TENANT_SCHEMA_VERSION` is 2.
- The router refuses a household database at any other version (`TENANT_UPGRADE_REQUIRED`). A new unit
  test asserts that the constant equals the highest tenant file and that the files have no gaps.
  Phase 4.5's comment claimed such a test existed; it did not.

## 41. Tenant isolation compatibility

- Every Phase 5 household read and write uses `householdTx` or `householdServiceTx`.
- In database mode, `incident_responses` and the retry columns live in the household database. Policies
  are `jk_tenant_user` (read) and `jk_tenant_service`. The identity pin is extended to the new table.
- The control-plane copies stay empty, and `jk_service` privileges are revoked as for the other
  household tables.
- Legacy migration, backup counts and the service-privilege grants include the new table.
- Tested in `tests/tenancy/database-mode.test.ts`, which also checks a household database is at version 2.

## 42. Cross-database consistency

**No dual writes.**

| Data | Where it is written |
|---|---|
| Responses and push outcomes | The household database only |
| Subscriptions, preferences and progress | The control plane only |

**Reads that span both** go control plane first (membership, preferences, subscriptions), then the
household database. `notifyAlert` reads current members from the control plane and writes outcomes to
the household.

**On a failure:**
- A tenant failure surfaces as "household database unavailable". There is no fallback to shared tables.
- The retry job re-checks membership in the control plane before each attempt.

## 43. Performance methodology

`tests/e2e/phase5-bench.spec.ts` (`BENCH=1`) was run **alone**, with no other suite or build running:
- the production build (`next start`) in shared mode on `jk_e2e`;
- one synthetic household with 201 incidents (200 resolved, 1 active);
- 60 timed requests per endpoint after 5 warm-up requests;
- 12 timed full navigations per page after a warm navigation;
- wall-clock time from the test process on the same machine, so there is no network latency.

Hardware: 13th Gen Intel Core i5-1345U, 12 logical cores, 16 GB RAM. Other user applications were open,
with 1–3 GB of memory free.

## 44. Performance results

Milliseconds. With 12 samples, the page "p95" equals the maximum.

| Endpoint | Median | p95 | Max |
|---|---|---|---|
| GET /api/household/status (4 s poll) | 34.2 | 57.5 | 66.3 |
| GET /api/household/alerts (40) | 47.7 | 67.0 | 88.1 |
| GET /api/household/alerts?limit=200 | 51.6 | 74.4 | 86.5 |
| GET /api/household/readiness | 29.0 | 46.0 | 61.1 |
| GET /api/alerts/[id] (detail + timeline) | 34.1 | 55.4 | 71.0 |

| Page (navigation → load) | Median | Max |
|---|---|---|
| /app | 427.6 | 629.5 |
| /app/alerts | 199.9 | 880.5 |
| /app/alerts/[id] | 123.1 | 138.9 |
| /app/history?range=month | 304.0 | 368.0 |
| /app/help | 142.1 | 189.7 |
| /app/practice | 140.2 | 197.6 |
| /app/profile | 152.9 | 225.5 |

**First-load JavaScript** (production build, Phase 4.5 → Phase 5):

| Page | Before | After |
|---|---|---|
| /app | 139 kB | 145 kB |
| /app/help | 133 kB | 134 kB |
| /app/practice | 129 kB | 135 kB |
| /app/profile | 175 kB | 178 kB |
| /app/history | 122 kB | 122 kB |
| /offline | 110 kB | 112 kB |
| /app/alerts/[id] | — | 135 kB (new) |

At 900 status polls per hour per open phone and a ~34 ms median, a single open phone costs about 31 s of
server time per hour. This is acceptable for a prototype. The figure is not a capacity claim: no
multi-household load test was run in Phase 5.

## 45. Security tests

Verified on the final code: `tests/integration/phase5-safety.test.ts` (11 tests). It covers:
- responses: duplicates, invalid status, another household, removed member, resolved incident, audit rows;
- detail 404s and the practice flag;
- readiness;
- coordination is administrator-only;
- push: send once, practice never pushed, retry ends in failed after 3 attempts, 410 revokes, the
  allow-list, removed members not retried;
- progress isolation from tutorial reset;
- platform readiness is system-administrator-only with suppression.

Also verified: `tests/tenancy/*` (48 tests, including the Phase 5 household-database test). The existing
cross-household HTTP suite (`household-security.spec.ts`), auth hardening and auth runtime suites all
pass. `phase5.spec` covers the browser side: `tel:` intercepted, no permission granted, member redirected
from `/system`.

## 46. Unit and integration tests

`npm test` on the final code: **400 / 400 passed in 32 files** (237 s). That is 40 more than the 360 baseline:
- 35 tests in the Phase 5 test files (22 + 1 + 11, plus 1 in `database-mode`);
- 5 generated by the existing route-guard test, one per new API route, each checked to be guarded.

It covers unit, integration (`jk_test`, reset by setup) and tenancy (`jk45_*` and `jk_tt_*` throwaway
databases).

New in Phase 5:
- `tests/unit/phase5-domain.test.ts` (22);
- `tests/unit/tenancy-config.test.ts` (1);
- `tests/integration/phase5-safety.test.ts` (11);
- one Phase 5 test in `tests/tenancy/database-mode.test.ts`.

## 47. Browser tests

Production build, `--workers=1`, run in four sequential groups on the final code: 

| Group | Specs | Result |
|---|---|---|
| 1 | a11y-responsive, auth-hardening, auth-runtime | 21 passed (2.4 min) |
| 2 | flows, household-security, phase2-ui | 21 passed (1.5 min) |
| 3, run A | phase3-1-layout, phase3-analytics, phase4-5-tutorials, phase4-system | 29 passed (7.7 min) |
| 3, run B (immediately after) | same | 29 passed (5.6 min) |
| 4 | phase5 | 15 passed (57 s) |

In total: **86 distinct tests passed, 0 failed, 0 flaky** (group 3 twice). The logs are kept in the
session's temporary folder, not in the repository.

**Not run in the final pass:**
- `phase3-1-screenshots`, `phase4-screenshots` and `phase5-screenshots` need `SHOTS=1`; `phase5-bench`
  needs `BENCH=1`. They are skipped by design in a normal run.
- The 45 Phase 5 screenshots were captured on `1e3eb37`. Since then, application code changed only in
  comments, so the captured UI is the final UI.
- The Phase 3.1 and Phase 4 screenshot sets are historical and were not regenerated.
- The benchmark (§44) ran on `5411545`, also with the same application code.

`tests/e2e/phase5.spec.ts` has 15 tests:
- Home (axe, freshness facts, readiness);
- genuine emergency (leave-first, no looping animation, honest "seen", responses in the database, no
  tour, banner not covering the header);
- genuine over practice;
- offline shut-off;
- alerts filters and incident detail;
- history;
- help, checklist persistence and the offline guide in three languages;
- practice (feedback, inert call, completion saved, genuine interruption);
- profile;
- administrator readiness;
- responsive sweep at 320–1440 px in Kannada and Hindi;
- service worker v4;
- category preference persistence;
- system administrator and member redirect;
- streamed rendering never shows a duplicate to the user (below).

**The three failures found in the interrupted Phase 5 run were investigated individually:**

| Test | Root cause | Fix |
|---|---|---|
| `a11y-responsive.spec.ts:116` | **Phase 5 regression.** The new Home "device overview" and Profile "notification facts" lists put icons and wrapper `<div>`s directly inside `<dl>` (axe `definition-list`, serious). | The decorative icon moved inside `<dt>`; each row holds only `<dt>`/`<dd>`. Same layout. |
| `auth-runtime.spec.ts:30` | **Intermittent hydration mismatch (React #418)**, reproduced 1 in 6 on the milestone-B code with the fixes stashed. `usePoll` seeded "last refreshed" and the provider's clock with `Date.now()` during render, so server and browser text could differ. Memory pressure was not the cause. | Both clocks are seeded from the payload's `serverTime`. Then 15 of 15 runs passed (5 + 10 repeats), and it passed in every later full run. |
| `flows.spec.ts:56` | **Deliberate Phase 5 wording changes** ("Practice" provenance badge and banner instead of "Simulation"), plus **two genuine defects**. The lifecycle list no longer stated the virtual-valve outcome, and step state was conveyed by colour only. A third defect showed in the snapshot: "Requested in 13 seconds". | The outcome sentence is restored, and done / current / not yet is given as text with `aria-current`. Past times are clamped (`lib/client/time.ts`). The test asserts the new wording exactly, plus the pressed "Seen by you" state. No assertion was removed. |

**Are the duplicates ever visible?** No. A new test (`phase5.spec`, "streamed rendering never shows a
duplicate…") samples the page from document start, on every animation frame and every DOM change. It
counts only elements actually rendered (`checkVisibility()`), and covers:
- the status headline;
- the emergency dialog;
- the shut-off button inside the dialog and on Home;
- the minimised banner;
- the "active alerts" and "monitoring" notices on the administrator pages.

In the final run the test passed: no element was ever rendered more than once. During the same run, up
to 2 hidden streamed copies were present at once on the device page (the test's recorded annotation). So
the second match is only ever the hidden, unrendered copy that React keeps until reveal. It is a
test-synchronisation issue, not a UI defect. The application did not need changing.

**Further issues found by the full runs**

| Issue | Cause | Fix |
|---|---|---|
| `phase2-ui.spec.ts:98`, `phase3-1-layout.spec.ts:167` (both of its navigations), `phase4-system.spec.ts:91`, and the Phase 5 spec and screenshots | **Test races, not product defects.** React 19.3 batches Suspense reveals: `$RC` queues a finished segment and reveals it on the next frame or after a throttle of up to about 300 ms. Until then a hidden `<div id="S:n">` holds a copy of the content. A strict id locator sees two elements and fails at once, and a click made during reveal can be dropped. | `streamSettled(page)` waits until no hidden `S:` segment remains before the strict assertion or click. It is a bounded Playwright poll (`expect(...).toHaveCount(0)`, 5 s timeout), not a sleep. The assertions themselves are unchanged. |
| Emergency banner hid the header | **Pre-existing since Phase 1.** The minimised banner was a fixed bar over the sticky header. | The banner now reserves its own row: the header and sidebar move down. `phase5.spec` asserts it. |
| Close button name | Accessible name "Hide this screen…" did not contain the visible "Close" (WCAG 2.5.3). | The name now starts with "Close". |
| Font precache | The first SW v4 cached all 84 font files. | Only 18 WOFF2 files for Latin, Devanagari and Kannada. |

## 48. Cold-development tests

`npm run test:e2e:dev` (cold `next dev`, own `.next-e2e-dev` folder; the auth runtime-error suite):
5 passed (1.6 min).

## 49. Firmware tests

`npm run test:fw`: "detection parity: all checks passed".

This runs the firmware's detection logic on the computer; no hardware is involved. Firmware is unchanged
in Phase 5.

## 50. Python and ML tests

`npm run test:py`: 6 passed (5.8 s).

ML is unchanged in Phase 5.

## 51. Accessibility results

| Check | Result on the final code |
|---|---|
| axe WCAG 2.2 A/AA on all public, household and administrator pages | 0 violations (`a11y-responsive.spec.ts`) |
| axe on the Phase 5 Home | 0 violations (`phase5.spec`) |
| `python scripts/contrast.py` | 33 PASS, 0 FAIL |
| Larger text, reduced motion, focus ring, tour containment | pass (existing suite) |

## 52. Responsive layout results

- The existing suite checks every household page at each width for no sideways scrolling and for the
  navigation never covering content. It also covers the Kannada/Hindi navigation, and the 320 px
  administrator header.
- `phase5.spec` sweeps Home, Alerts, History, Help, Practice and Profile at 320, 390, 768 and 1440 px in
  Kannada, and Home at 360 px in Hindi.
- All pass.
- Screenshots (`responsive-*`, `language-*`) were inspected by eye. Two problems showed only in full-page
  captures (fixed navigation painted mid-page, and the desktop sidebar affected by the capture CSS). These
  were corrected in the capture harness, not the app.

## 53. Dependency audit

The first `npm audit` found 1 low-severity advisory: `minimatch` 11.0.9, a dependency of
`@typescript-eslint/typescript-estree`, so development and lint tooling only. `npm audit fix` (**not**
`--force`) changed only `minimatch` 11.0.9 → 11.0.11 in the lockfile.

Final result: **found 0 vulnerabilities** (`npm audit`, 8 December 2026).

No dependency was added in Phase 5.

## 54. Production build

`npm run build` on the final code: succeeded (Next.js 15.5.29, `next build`).

Route sizes are in §44.

## 55. Remaining limitations

- Kannada and Hindi safety-critical text has not been reviewed by native speakers.
- The emergency guidance has not been reviewed by an authority.
- No usability study with elderly users or family members was done.
- Polling every 4 s is not instant: an incident can take up to about 4 s (longer with back-off) to appear
  on an open phone.
- Push can be delayed or hidden by the phone, and that cannot be overridden.
- Self-reported responses can be wrong or stale.
- Readiness counts measure learning activity, not safety.
- No multi-household load test was run (§44).
- Browser e2e runs in shared tenancy mode. Database mode is covered by integration tests, not by browser
  tests.
- The Phase 4.5 report still has placeholders (§3).

## 56. Unverified external services

- **Real Web Push delivery** to FCM, Mozilla, Apple or Windows was not tested. No VAPID keys are
  configured locally, and the sender is mocked.
- Live hosted deployment and real recipients were not tested; they need separate authorisation.
- Install prompts were tested only for the presence of the UI, not as a real installation on a phone.
- `tel:` dialling was not tested: it was intercepted by design.

## 57. Unverified physical hardware

The ESP32 prototype, the sensors, the relay or valve and real gas were **not** used. Actuation logic is
unchanged. Nothing about physical shut-off is verified by Phase 5. See
[PROTOTYPE_SAFETY_LIMITATIONS.md](../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md).

## 58. Development database adoption

`jk_dev` was checked **read-only** on 8 December 2026:
- the latest applied migration is `20261129000005` (Phase 1);
- it holds 2 households, 5 profiles, 0 alerts and 0 readings.

Phase 5 applied nothing to it. To adopt Phase 5:
1. Back up with `pg_dump`.
2. Run `npm run db:migrate`, which applies 0006–0016.
3. Optionally run `npm run db:roles -- --apply --generate`.
4. Only in database mode: `npm run tenancy -- migrate --all`.

**Never** `db:reset`. The full procedure, with rollback, is in
[PHASE5_SETUP_AND_DEV_DATABASE_UPGRADE.md](../setup/PHASE5_SETUP_AND_DEV_DATABASE_UPGRADE.md). After the
final runs: re-checked in a read-only transaction on 8 December 2026 after every test had finished. Latest migration
`20261129000005_simulation_heartbeat.sql` (applied 29 November 2026); 2 households, 5 profiles, 0 alerts,
0 readings, the same as before Phase 5. The only role on the server that can log in is `postgres`, so
every test login is disabled. No test household database is left behind.

## 59. Git commits

Branch `feature/phase-5-intelligent-household-safety`, from `0bff047`. Nothing was pushed or merged.

| Commit | Content |
|---|---|
| `f3e7a37` | Phase 4.5 carry-over: previously uncommitted Phase 4.5 files, committed as found |
| `d6f95d7` | Milestone A: status engine, emergency experience, family coordination, notifications, migrations |
| `35b8a01` | Milestone B: help, checklist, practice, history, profile, offline guide, platform readiness |
| `a063f76` | Regression fixes from the full e2e run (definition lists, hydration, shut-off stages); Phase 5 browser tests |
| `1e3eb37` | Emergency banner no longer covers the header; screenshot harness; `minimatch` patch |
| `5411545` | Household endpoint and page-load benchmark with recorded results |
| `50d695e` | Streamed-segment synchronisation in two older tests; duplicate-rendering test; schema-version test (**final code**) |
| the commit containing this report | Documentation, README, docs index, 45 screenshots |

## 60. Recommended Phase 6 scope

Not started. Recommended:
1. Native-speaker review of the Kannada and Hindi safety text, and expert review of the guidance.
2. A small supervised usability study with elderly users, using practice scenarios only.
3. Live Web Push verification on Android and iOS with separately authorised test devices and keys.
4. The approved `jk_dev` adoption, Phase 4.5 then Phase 5, following the runbooks.
5. Browser e2e in tenancy database mode.
6. Server-sent events, or a shorter poll for open emergency screens, if measurements justify it.
7. Supervised bench validation of a valve position sensor before any "verified closed" wording.
8. A multi-household load test of the status poll.
9. Completing the Phase 4.5 report's placeholders from a fresh Phase 4.5 verification run.
