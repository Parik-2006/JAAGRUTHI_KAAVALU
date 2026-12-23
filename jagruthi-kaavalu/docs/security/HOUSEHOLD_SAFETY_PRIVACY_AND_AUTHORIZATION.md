# Household safety: privacy and authorization (Phase 5)

This document consolidates two topics: notification privacy, and how emergency commands and family
responses are authorized. Earlier rules still apply:
- household isolation: [PHASE2_SECURITY_ARCHITECTURE.md](PHASE2_SECURITY_ARCHITECTURE.md);
- household database security: [TENANT_DATABASE_SECURITY.md](TENANT_DATABASE_SECURITY.md);
- general safety rules: [SECURITY_AND_SAFETY.md](SECURITY_AND_SAFETY.md).

## 1. Authorization matrix (Phase 5 additions)

| Action | Who | Enforced where |
|---|---|---|
| Record "seen" / "outside" / "needs assistance" (`POST /api/alerts/[id]/respond`) | Current member of the incident's household, incident active | `record_incident_response` (SECURITY DEFINER): membership and `status = 'active'` checked in the database. Rejections are audited (`FORBIDDEN`, `INCIDENT_NOT_ACTIVE`, `VALIDATION_FAILED`). |
| Read incident detail and family responses (`GET /api/alerts/[id]`) | Members of that household | `householdTx` + RLS (`incident_responses_read` in shared mode; `jk_tenant_user` policy in database mode). Another household's id returns 404. |
| Readiness counts (`GET /api/household/readiness`) | Members | `household_readiness()` returns counts only |
| Incident coordination summary (`/app/manage`) | Household administrator | Explicit role check in `incidentCoordination`, because `householdTx`'s `adminOnly` is enforced only in database mode (found during Phase 5) |
| Shut-off request (`POST /api/commands/shutoff`) | Any active member (unchanged since Phase 1) | `request_shutoff()` re-checks membership and device state in the database. It is idempotent per key and per open command, has a 2-minute deadline and a rate limit of 30 per minute per person, and audits `command.request`. |
| Reopen gas / reverse a shut-off | **Nobody**: no such endpoint, function or button exists | — |
| Push subscribe (`POST /api/me/push`) | The signed-in person, for themselves | Endpoint allow-list (SSRF), stored in the control plane under the person |
| Test notification (`POST /api/me/push/test`) | The signed-in person | Sends only to their own live subscriptions |
| Checklist / practice progress (`POST`/`DELETE /api/me/progress`) | The signed-in person | `tutorial_progress` rows keyed by user (RLS) |
| Platform readiness totals (`/system/notifications`) | System administrator | `platform_safety_readiness()` raises `FORBIDDEN` for anyone else. It returns 5 counts; values 1–4 are shown as "fewer than 5". |

**Audit actions added:** `alert.acknowledge` and `incident.response` (with the status and the practice
flag), written to `public.audit_logs` by the database functions.

## 2. Family responses: what is and is not collected

- **No location is collected.** "Outside / away" is a self-report and proves nothing about where someone is.
- **"Needs assistance" contacts nobody.** It is visible only to members of the same household. The screen
  and the Help page say this.
- **"Seen" is not "resolved"**, and it does not mean the leak has stopped, the gas is off or anyone is safe.
- Responses are append-only household data:
  - they are stored in the household's database in database mode;
  - administrators see counts and minutes to first acknowledgement;
  - system administrators see nothing about them.

## 3. Notification privacy

| Data | Where | Who can read it |
|---|---|---|
| Push subscription: endpoint, p256dh, auth key | Control plane, `notification_subscriptions` (person data) | The person, through `PUT /api/me/push` (only "registered here", counts and last accepted time are returned, never the endpoint or keys), and the server's sender |
| Delivery outcomes (`notification_logs`) | Household data | Household members (incident timeline: outcomes grouped by channel); administrators (counts); platform: aggregate counts only (Phase 4) |
| Lock-screen text | Sent to the push service | Generic alert wording in the person's language, plus a link. No household name, readings, device identifiers or other members' names. |
| VAPID private key | `.env.local` / server environment only | Never sent to the browser. Only `NEXT_PUBLIC_VAPID_PUBLIC_KEY` is public. |

- **Permission is never requested automatically.** It is requested only after the person presses the
  button. If permission is denied, the app shows help text and makes no repeated prompts.
- **Leaving.** Signing out or leaving the household unregisters this browser's subscription first
  (`signOutClient`, `disablePushHere`). Signing out keeps only the chosen language on the device.

## 4. Practice and test isolation

- Simulation alerts require a virtual device. This is enforced by the database trigger
  `SIMULATION_ISOLATION`, from Phase 3.
- Practice incidents are recorded in-app only. Their push row is `skipped` with the reason
  "practice: not pushed".
- Guided practice scenarios read and write no household data, contain no `tel:` link, and create no
  alert, command or notification. `tests/e2e/phase5.spec.ts` checks this against the database.
- Automated tests never contact a push service (mocked sender), never follow `tel:` links (intercepted),
  never grant notification permission on a real service, and use only `jk_test`, `jk_e2e`, `jk45_*` and
  `jk_tt_*`.

## 5. Small-cohort suppression

- `SMALL_COHORT = 5` (`src/lib/server/platform.ts`). Any platform-wide count from 1 to 4 is replaced by
  "fewer than 5", because such a small total can identify the people behind it. Zero is shown as 0.
- The card reads **one** control-plane function. There is no fan-out across household databases and no
  per-household rows.
- Covered by `tests/integration/phase5-safety.test.ts` (system administrator only, values hidden below 5)
  and `tests/e2e/phase5.spec.ts`. The browser test also checks that a household member is redirected
  away from the console.

## 6. Security verification performed in Phase 5

| Check | Test |
|---|---|
| Responses: duplicates, invalid status, other household, removed member, resolved incident; audit rows | `tests/integration/phase5-safety.test.ts` |
| Detail: 404 for another household's or an unknown incident | integration + `phase5.spec` |
| Coordination is administrator-only in shared mode | integration |
| Push: send once per (alert, person); practice never pushed; retry ends in `failed` after 3 attempts; 410 revokes; allow-list rejects other hosts; a removed member is not retried | integration (mocked sender) |
| Household-database mode: Phase 5 tables in the household database, version 2 | `tests/tenancy/database-mode.test.ts` |
| Schema version equals the highest tenant migration file | `tests/unit/tenancy-config.test.ts` (added in Phase 5; the Phase 4.5 comment had pointed to a test that did not exist) |
| Existing cross-household, auth-hardening and tenancy suites | unchanged, all passing (see the report) |
