# Jagruthi Kaavalu: Phase 2 implementation report

**Scope:** authentication, secure household architecture, membership management, database integrity and authorization.
**Branch:** `feature/phase-2-household-auth-security`, created from `feature/phase-1-premium-ui-ux` at `375e7f3`, the end of Phase 1.1.
**Date:** 2026-11-29.
Nothing was pushed, merged or deployed. `jk_dev` was only read (one counts-only, read-only query). All destructive and test work used `jk_test`, `jk_e2e` and the throwaway `jk_upgrade`.

## 1. Executive summary

- **Confirmed weaknesses, fixed test-first.** Phase 2 confirmed five authentication weaknesses with tests that failed on Phase 1.1 and now pass:
  - an open redirect;
  - sessions that kept working after logout;
  - a login rate limit that could be bypassed;
  - account enumeration through a lockout;
  - `anon` execute rights on two functions.
- **Additional hardening:** server-side revocable sessions, re-authentication, password change and "sign out other devices", versioned password hashing, and stricter API, CSRF, caching and redirect handling.
- **Household model:** 3 family seats plus 1 administrator, enforced under concurrency. Administrator transfer is now propose-and-accept with password re-confirmation. Invitations gained a full lifecycle (regenerate, revoke, expiry, replay protection). Households are archived instead of deleted. Audit records are append-only.
- **Management UI:** a professional management interface in English, Kannada and Hindi.
- **Isolation:** strengthened and documented in three layers. The original requirement of a **separate physical database per household is not implemented and remains outstanding**. A comparison and migration design are in `docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`.

## 2. Baseline (before changes)

| Check | Result |
|---|---|
| Git | `feature/phase-1-premium-ui-ux`, clean, 13 Phase 1 and 1.1 commits |
| Lint / typecheck | 0 / 0 |
| Unit + integration | 83/83 |
| Production e2e (Phase 1.1 suites) | 24/24 in Phase 1.1. In the Phase 2 baseline run, the new confirmation spec was included: 19 passed, 9 failed. **The 4 failures of `auth-hardening.spec.ts` confirm the weaknesses**; 5 more were collateral, because that spec exhausted the single shared login bucket and locked a demo account. That is itself the global-lockout weakness. |
| `jk_dev` (read-only, counts only) | 2 households, 4 memberships, 2 pending invitations, 0 multi-admin households, 0 households over 3 members or 4 accounts, 5 migrations applied |
| DB roles (`jk_test`) | `authenticated`: no superuser, no BYPASSRLS, owns no tables. The app's connection role (`postgres`) is a superuser and is used only via `asService()`. **`anon` could execute `my_email_verified` and `set_research_consent`.** |

## 3. Authentication before Phase 2

- **Registration:** scrypt (N=2^14) hash, a verification email with a 24 h single-use digest token, and the same response for existing emails.
- **Sessions:** a stateless cookie `base64({uid, exp}).HMAC`, valid 7 days. Logout only deleted the cookie, so a copied cookie stayed valid; password reset did not end other sessions.
- **Login limit:** `rateLimit("login:" + X-Forwarded-For ?? "local", 30, 600)`, which the client could rotate. Without the header, every client shared one bucket.
- **Lockout:** 5 failed logins locked an existing account for 15 minutes and returned `ACCOUNT_LOCKED`, but unknown emails never locked, which enabled enumeration.
- **Redirects:** `next` was checked with `startsWith("/") && !startsWith("//")`, which `/\evil.example` bypasses.
- **Roles and membership:** loaded from the database on every request. This was already good: removal took effect immediately.

## 4. Authentication after Phase 2

See `docs/security/PHASE2_SECURITY_ARCHITECTURE.md` for diagrams.

- `local_auth.sessions`: an opaque 256-bit token in the cookie (HMAC-signed), with only its digest stored. A new token is issued at every sign-in. Sessions are revoked on logout, password change (others), password reset (all) and "sign out other devices", with at most 20 live per account.
- `reauth_at`: password re-entry is valid for 10 minutes. It is required to propose an administrator transfer.
- Sign-in failures are limited per email (10 / 15 min), or per email + source with `TRUST_PROXY=1`. Unknown emails are counted identically, with similar timing via a dummy hash. A per-source limit also applies, and `X-Forwarded-For` is trusted only with `TRUST_PROXY=1`.
- **Honest limitation:** without a trusted proxy, the email bucket is a temporary, renewable block. Someone who knows an email can keep it blocked with about 10 bad attempts per 15 minutes. What Phase 2 fixed is the enumeration and the stored lock, not this denial of service.
- Passwords: scrypt N=2^16, with parameters stored in the hash and legacy hashes re-hashed at sign-in.
- Only the newest reset link works. Verification and reset endpoints refuse to run in Supabase mode.
- The production session secret refuses the `.env.example` value.
- The Phase 1.1 single-navigation authentication transitions are preserved; the dev-mode regression suite passes.

## 5. Household database architecture and 6. Physical versus logical isolation

The architecture is a shared PostgreSQL database with three enforcement layers: application scoping, RLS as `authenticated`, and SECURITY DEFINER write functions. Phase 2 added:

- cross-table household consistency triggers;
- append-only audit;
- a membership check on seat usage;
- privilege hygiene.

**Physical per-household databases are not implemented.** This is stated plainly, together with the comparison table and a staged migration design (control plane plus tenant databases, provisioning worker, routing, one household at a time). See `docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`.

## 7. Household capacity model

- **3 family seats + 1 administrator.** `household_members.occupies_seat`: members are always `true`; the administrator chooses.
- **Pending invitations reserve seats** until accepted, revoked or expired.
- **Enforcement:**
  - the trigger `enforce_member_cap` (seats ≤ 3, accounts ≤ 4) runs under the household row lock on every insert and update path;
  - the functions run the same checks;
  - the UI disables invitations when the household is full.
- Scenarios A–D are tested.
- Existing administrators default to "manage only", so all previously valid households remain valid. That is verified on `jk_upgrade` and in the read-only `jk_dev` counts.

## 8. Administrator and member dual role

There is one account and one identity:

- **Authority** comes from `household_members.role = 'admin'`.
- **Seat allocation** comes from `occupies_seat`.
- **Platform privilege** comes from `profiles.system_role`, which is separate and never granted by household roles.

The administrator always has every household safety feature (Home, Alerts, History, Safety & Help, Profile, notifications) plus management.

## 9. Authorization permission matrix

Documented in `docs/security/PHASE2_SECURITY_ARCHITECTURE.md` §4, covering visitor, signed-in user without a household, member, administrator, system administrator and device.

Central guards are `requireUser`, `requireMember`, `requireHouseholdAdmin`, `requireSystemAdmin`, `requireRecentAuth`, `requirePageUser` and `requireSystemPageUser`. `tests/unit/route-guards.test.ts` fails for any unguarded API route that is not on the justified public allowlist.

## 10. Registration flow

Unchanged UX: register a household, join by invitation, or log in.

`create_household()` now:

- requires a verified email at the database level;
- normalises whitespace and enforces 2–60 characters;
- is idempotent for a repeated submission within 10 minutes;
- is rate-limited (10 per hour);
- is atomic, so no orphans can exist (a failed call rolls back the whole transaction).

One household per account remains the rule (unchanged `unique(user_id)`).

## 11. Invitation architecture and 12. Lifecycle

- **Token:** 256 bits; only its digest is stored. It is bound to an email, single use and valid 72 h. The recipient cannot choose a role or household.
- **New functions:**
  - `regenerate_invitation`: the old link dies, and an expired invitation needs a free seat to be revived;
  - `revoke_invitation`: stamps `revoked_at` and `revoked_by`, and errors if the invitation is not pending;
  - acceptance re-checks the token under the lock;
  - archived households hide their invitations.
- **Pages:** invitation pages are `no-store` with `Referrer-Policy: no-referrer`.
- **Logging:** tokens never appear in audit logs or errors; invitation audit entries store only the email domain.
- **State diagram:** `docs/architecture/HOUSEHOLD_LIFECYCLE.md`.

## 13. Household management UI and 14. Member management

Built with Phase 1 design tokens and components, with tours updated in all three languages.

- **Overview:** household card (rename), seat summary, safety status (same honest status as Home), shortcuts, recent security activity including refused attempts.
- **Family:**
  - a SeatMeter showing seats in use, held by an invitation and free, plus the administrator;
  - the administrator seat switch and a pending-transfer banner;
  - member cards (name, email, role, seat, joined date) with an accessible actions sheet: make administrator, remove;
  - an invitations list with status, "Send a new link" and cancel, plus the invite form.
- **Home:** the recipient's accept/decline card, shown **below** the safety status and emergency controls.
- **Profile:** change password, how many other devices are signed in, sign out other devices.
- **Removal:**
  - revokes the person's push subscriptions;
  - cancels transfers involving them;
  - takes effect on their existing session at the next request (tested over HTTP);
  - keeps their account.

## 15. Ownership transfer

The flow is propose, then accept:

1. The administrator re-enters their password (within the last 10 minutes) and proposes.
2. The proposal lasts 48 h, one pending per household.
3. Only the recipient can accept or decline.
4. Acceptance is atomic: demote, then promote, then a final invariant check for exactly one administrator and ≤ 3 seats. Seat choices swap, so capacity is always preserved.
5. The outgoing administrator loses management rights on their next request (tested).

Other details:

- The old one-step `transfer_admin()` is no longer executable.
- There is no system-administrator takeover. A manual recovery procedure is documented.

## 16. Session security

See §4. The cookie is `HttpOnly`, `SameSite=Lax` and `Path=/`, with `Secure` in production, so localhost over plain HTTP keeps working.

## 17. Rate limiting

The table is in the security architecture document §5. The limiter is PostgreSQL-backed, atomic and bounded, returns `Retry-After`, and has no Redis dependency. The emergency shut-off is deliberately not rate-limited like authentication; it is idempotent per device.

## 18. Password and token security

See the security architecture document §6. MFA is documented as a future requirement for privileged roles and is not implemented.

## 19. Database integrity, 20. New migrations, 21. RLS changes and 22. Concurrency

**Migration `20261129000006_phase2_household_security.sql`** (forward-only, non-destructive):

- **Privilege hygiene:** `ALTER DEFAULT PRIVILEGES … REVOKE EXECUTE … FROM PUBLIC`, with explicit grants. A test asserts `anon` can execute nothing in `public`.
- **Seats:** `occupies_seat` with a check constraint, the cap trigger, `set_admin_seat` and `household_seat_usage` (members only).
- **Lifecycle:** `households.archived_at`, archiving `leave_household`, idempotent and verified `create_household`, `rename_household`, and `cancel_transfers_for`.
- **Invitations:** `revoked_at`, `revoked_by`, `regenerated_at`, `regenerate_invitation`, and revised revoke, preview and accept functions.
- **Transfers:** new table `household_admin_transfers` with RLS policy `admin_transfers_read` and unique partial index `admin_transfer_one_pending`; functions `initiate_`, `cancel_` and `respond_admin_transfer`.
- **Audit:** the append-only trigger and `purge_audit_logs` (≥ 180 days, system administrator only).
- **Consistency:** `enforce_device_household` triggers on `device_commands` and `alert_events`.
- **Search paths:** every new SECURITY DEFINER function pins `search_path = public, pg_temp`.

**Local auth shim** (idempotent, local mode only): `local_auth.sessions` and `credentials.password_changed_at`. It is never referenced from `supabase/migrations/`.

**Upgrade test:** migrations 1–5, then legacy data, then migration 6, on `jk_upgrade`. Counts are identical, seat flags are correct, the new rules are enforced, and re-running is a no-op.

**RLS changes:**

- New policy `admin_transfers_read`.
- No existing policy was loosened.
- `household_seat_usage` refuses non-members.

**Concurrency:** household-row `FOR UPDATE` in every membership, seat, invitation and transfer function; token-row locks for pairing. There are forced-overlap tests for the final seat, transfer proposals, acceptance racing a cancellation, and pairing.

## 23. Audit logging

- **Events:** household create, rename, archive and admin seat; invitation create, regenerate, revoke and accept; member remove and leave; transfer initiated, completed, declined and cancelled; device events (existing); `auth.password_changed`, `auth.password_reset` and `auth.sessions_revoked`, which are account-level with `household_id` null, so administrators don't see them.
- **Rejected attempts:** non-admin or cross-household remove, revoke and transfer attempts are recorded in the caller's household.
- **Excluded:** no passwords, hashes, tokens, session ids, device secrets or headers are logged.
- **Access:** rows are append-only; household administrators read only their own household's rows.
- **Retention:** `docs/database/DATA_RETENTION.md`.

## 24. Device ownership security

See the security architecture document §8.

- Pairing races are tested.
- Device and human identities are separated (tested both ways over HTTP).
- One device cannot see or acknowledge another device's commands (tested).
- Commands and alerts must match their device's household.
- No physical valve was operated.

## 25. Local and Supabase compatibility

- **Local mode** needs no external service: no Supabase, no Google, no email provider, no internet.
- **Supabase mode:**
  - identity comes from the verified JWT; roles and membership come from the database, never from token metadata;
  - logout is limited to the current session ("local" scope), and "sign out others" uses `scope: "others"`;
  - local-only endpoints answer `USE_SUPABASE_AUTH`;
  - re-authentication uses `last_sign_in_at`.
- **Google sign-in** stays hidden in local mode.
- Accounts are not auto-linked by email.
- **Not verified against a live Supabase project or Google OAuth**; no provider credentials were created.

## 26. API security improvements

- `Cache-Control: private, no-store` on all API responses.
- Request body caps (32 KB; 256 KB for device and simulation routes), checked from `Content-Length` before reading and against the actual byte length.
- Rejection of `Sec-Fetch-Site: cross-site`, on top of the Origin check.
- Strict schemas for household rename, seat, transfer response and password change; a client-supplied `systemRole` or `householdId` gets 422.
- Malformed ids answer 404 instead of 500 (Postgres `22P02` is mapped).
- `safeNext()` everywhere a redirect target is handled.

## 27. Cross-household isolation tests

The HTTP-level tests live in `tests/e2e/household-security.spec.ts` (8 tests). The database-level ones live in `tests/integration/phase2-household.test.ts` (21 tests) and the existing `db-security.test.ts`. Each requested scenario maps to tests as follows:

| # | Scenario | Test |
|---|---|---|
| 1–4, 11–12 | Admin A cannot read or change B, remove B members, or revoke or renew B invitations; forged ids and URLs | e2e "administrator A cannot…"; integration cross-household |
| 5–7, 13 | Member A1: no admin actions, no self-promotion, no system endpoints, client role ignored | e2e "member A1 cannot…" |
| 8 | Unauthenticated access refused | e2e "unauthenticated visitors…" |
| 9 | Removed member loses access on the existing session | e2e "a removed member…" |
| 10 | Device cannot use another device's commands | e2e "a device cannot…" |
| 14–17 | Expired, revoked, reused and wrong-recipient invitations | e2e "invitations: …"; integration lifecycle |
| 18 | Simultaneous final-seat acceptance | integration "final-seat race" (forced overlap) |
| 19 | Simultaneous transfers | integration "concurrent proposals" and "acceptance racing a cancellation" |
| 20 | Failed creation leaves no orphans | integration "creation needs a verified email…" (each function is one transaction) |
| 21 | Logout ends access | e2e `auth-hardening` "a session cookie stops working after logout" |
| 22 | Password change invalidates other sessions | e2e "changing the password…"; integration session test |
| 23 | No cached household data after switching accounts | e2e "account switching…" (`no-store`; the service worker never caches `/api/*`) |
| 24 | Concurrent pairing | integration "one pairing code used by two households at once" |
| 25 | Restricted database roles | all integration tests run as `authenticated`; "anonymous callers cannot execute any public function" |

## 28. Accessibility, 29. Multilingual, 30. Responsive

- **axe-core (WCAG 2.0, 2.1 and 2.2 A/AA):**
  - 0 violations on all Phase 1.1 pages, still passing;
  - 0 violations on the Overview, Family and Activity screens in **English, Kannada and Hindi**.
- **Focus return:** the UI spec found that dialogs did not give focus back to the button that opened them. Fixed for every dialog (WCAG 2.4.3), and the keyboard test passes.
- **Other checks:** larger text without overflow; reduced motion; tours inside the viewport.
- **Limits of automation:** these results are not a claim of full WCAG compliance. No manual screen-reader walkthrough was done.
- **Translations:** 77 new keys in each language, with real Kannada and Hindi text and the parity, placeholder and non-empty tests passing. Native-speaker review is recommended.
- **Responsive:** management screens at all 12 viewport sizes, including 844×390 and 667×375 landscape, with no horizontal overflow and the navigation never covering content. Screenshots are in `docs/reports/screenshots/phase-2/`, using demo data only.

## 31. Dependency changes

**None.** Phase 2 added, removed and upgraded no packages. It uses only what was already installed:

- Node's built-in `crypto`, for scrypt, HMAC and random tokens;
- `postgres`;
- `zod`;
- Radix Dialog;
- `@axe-core/playwright` (a dev dependency added in Phase 1.1).

`npm audit`: 0 vulnerabilities.

## 32. Test commands and actual outcomes

| Command | Before | After |
|---|---|---|
| `npm run lint` | 0 issues | 0 issues |
| `npm run typecheck` | 0 errors | 0 errors |
| `npm test` (unit + integration on `jk_test`, plus the upgrade test on `jk_upgrade`) | 83 | **174 passed** (12 files) |
| `npm run test:e2e` (production server, `jk_e2e`) | 24 | **42/42 passed** (final run, 7.9 min) |
| `npm run test:e2e:dev` (cold `next dev`) | 5 | **5/5 passed**; no `frame.join` or other runtime errors |
| `npm run test:fw` | pass | pass |
| `npm run test:py` | 6 | 6 passed |
| `npm run build` | success | success |
| `npm audit` | 0 | 0 vulnerabilities |
| `python scripts/contrast.py` | 33 | 33 PASS |

**Problems found and fixed while getting to the final run:**
- **Responsive test timeout.** The 12-viewport test now waits for a stable layout (the session count loads after render), which pushed it past the 60 s default. It now has a 5-minute budget.
- **Fixture ordering.** Two problems appeared only in full runs. One fixture tried to add a second active physical device to household A, which the database correctly refused. A leftover simulated leak's emergency overlay correctly blocked clicks. The fixtures are now order-independent.

## 33. Existing functionality preserved

These all continue to pass in the e2e suites:

- Home, Alerts, History, Safety & Help, Profile, the offline page, the PWA manifest and practice mode;
- the honest status states and emergency overlay;
- logo, design system and tours;
- the Phase 1.1 dev-mode login fix.

The only deliberate behaviour changes are:

- the transfer flow (propose and accept);
- archiving instead of deleting;
- the stored account lockout replaced by a per-email failure window (see §4 for its remaining denial-of-service limitation);
- server-side sessions, so everyone signs in once after upgrading;
- the seat-based capacity wording.

## 34. Development database migration instructions

See `docs/setup/PHASE2_DEV_DATABASE_UPGRADE.md`. In short: stop the dev server, run `npm run db:migrate`, run `npm run dev`, then sign in again. Never run `db:reset` on `jk_dev`.

## 35. Known limitations

- Physical per-household databases are not implemented (§6).
- Supabase mode, Google OAuth, real email and Web Push were not tested live.
- No account deletion or account deactivation was added. Household archiving is the reversible operation; un-archiving is manual.
- The connection role is the PostgreSQL superuser for server-side (`asService`) paths. A least-privilege login role is recommended for production.
- Per-source rate limits share one `direct` key unless `TRUST_PROXY=1`.
- The local mailbox stores raw links by design (development only).
- The offline page is English-only (from Phase 1.1).
- No manual screen-reader audit was done.

## 36. Remaining security risks

- **Database bypass:** any future misuse of `asService()` with request-supplied ids would bypass RLS. Mitigation: code review; the route-guard test; documented call sites.
- **Phishing:** a compromised administrator email could be used to phish members with valid-looking links. Mitigation: links are bound to the invitee's email; recommend MFA for administrators (future).
- **Targeted sign-in blocking:** without `TRUST_PROXY=1`, a known email can be kept blocked (§4). Mitigation: configure a trusted proxy; consider CAPTCHA or an emailed sign-in link.
- **Privilege defaults on hosted Supabase:** hosted projects usually grant new tables and functions directly to `anon` and `authenticated`. Migration 6 revokes its new objects explicitly, but the local "anon can execute nothing" test cannot detect such defaults; re-check grants on the hosted project at deployment.
- **Abuse limits are not a DoS defence:** the rate limits are per process window; a distributed attacker behind many IPs is limited only by per-email buckets when `TRUST_PROXY` is off.
- **No MFA:** there is no multi-factor authentication for system administrators.

## 37. Git

- **Branch:** `feature/phase-2-household-auth-security`.
- **Commits:** 7 on top of `375e7f3` (Phase 1.1):

  | Commit | Contents |
  |---|---|
  | `a35cec8` | Database: seats, transfer, archiving, invitation lifecycle, audit |
  | `e9e211a` | Authentication: sessions, rate limits, redirect and API hardening |
  | `ceef920` | Login form redirect validation |
  | `b8d343a` | Household APIs, management UI, cross-household tests |
  | `4014b96` | Route-guard test, dialog focus return, UI spec |
  | `778293b` | Documentation, screenshots, report |
  | (this commit) | Final test results |
- **Nothing pushed, merged or deployed.**

## 38. Phase 3 recommendations

Phase 3 is the household administrator dashboard:

- device health over time;
- alert response times per member, from the audit and acknowledgement data;
- notification delivery reliability;
- a household safety report (printable).

Separately, plan the least-privilege production role and MFA before Phase 8. Decide whether the physical per-household database requirement must be met; if so, schedule the migration design in §6 as its own phase.
