# Phase 2 security architecture

This document covers authentication, sessions, authorization, rate limiting and device identity, as implemented on `feature/phase-2-household-auth-security`. Related documents:

- `docs/security/AUTHENTICATION_AND_AUTHORIZATION.md` (Phase 1 baseline)
- `docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`
- `docs/architecture/HOUSEHOLD_LIFECYCLE.md`

## 1. Identities

| Identity | How it is proven | Where it is checked |
|---|---|---|
| Visitor | nothing | Public pages and the auth endpoints on the allowlist in `tests/unit/route-guards.test.ts` |
| Signed-in user (local mode) | Opaque session token in the `jk_session` cookie, HMAC-signed; its SHA-256 digest must match a live row in `local_auth.sessions` | `getSessionInfo()` / `getCurrentUser()` in `src/lib/server/auth.ts` on every request |
| Signed-in user (Supabase mode) | Supabase JWT, verified by `supabase.auth.getUser()` | Same functions. Roles and membership are always read from the database, never from token metadata |
| Household member / administrator | A row in `public.household_members` (`role`, `occupies_seat`) | `requireMember()` / `requireHouseholdAdmin()` in the API; `is_household_member()` / `is_household_admin()` in RLS and SECURITY DEFINER functions |
| System administrator | `public.profiles.system_role = 'system_admin'` (set only by the seed script, from `SYSTEM_ADMIN_EMAILS`) | `requireSystemAdmin()`, `requireSystemPageUser()`, `is_system_admin()` |
| Device | `Authorization: Bearer <device-uuid>.<secret>`; the secret's SHA-256 is compared in constant time with `device_credentials.secret_hash` | `authenticateDevice()` in `src/lib/server/services/devices.ts`; only `/api/device/*` |

Human and device identities never mix:

- Device endpoints ignore cookies.
- Human endpoints ignore `Authorization` headers.
- Both directions are tested in `tests/e2e/household-security.spec.ts`.

## 2. Authentication flow (local mode)

```mermaid
sequenceDiagram
  participant B as Browser (LoginForm)
  participant L as POST /api/auth/login
  participant A as auth.ts localSignIn()
  participant DB as PostgreSQL
  B->>L: email, password (same-origin JSON)
  L->>DB: rate_limits: login:src:<source> (+1)
  L->>A: localSignIn
  A->>DB: rate_limits: login-fail:<sha256(email)> >= 10 in 15 min? → 429 Retry-After
  A->>DB: auth.users + local_auth.credentials (by lower(email))
  A->>A: scrypt verify (dummy hash for unknown emails)
  alt wrong password or unknown email
    A->>DB: login-fail bucket +1
    A-->>B: 401 INVALID_CREDENTIALS (identical for both)
  else correct
    A->>DB: rehash if legacy parameters
    A->>DB: insert local_auth.sessions (token digest, 7 d, reauth_at = now)
    A-->>B: Set-Cookie jk_session=<token>.<hmac> (HttpOnly, SameSite=Lax, Secure in prod)
    B->>B: window.location.assign(safeNext(next))  (one navigation, Phase 1.1)
  end
```

Every later request resolves the cookie to a session row:

1. Is the HMAC valid?
2. Does the digest match a row?
3. Is the session unrevoked and unexpired?

Then the profile and membership are loaded from the database, so role changes and removals take effect on the next request.

## 3. Session lifecycle

```mermaid
stateDiagram-v2
  [*] --> Live: sign-in / email verification (new random token)
  Live --> Live: request (last_seen_at refreshed at most every 5 min)
  Live --> Fresh: password re-entry (reauth_at = now)
  Fresh --> Live: after 10 minutes
  Live --> Revoked: logout (this session)
  Live --> Revoked: "sign out other devices"
  Live --> Revoked: password change (all other sessions)
  Live --> Revoked: password reset (all sessions)
  Live --> Revoked: more than 20 live sessions (oldest)
  Live --> Expired: 7 days
  Revoked --> [*]
  Expired --> [*]
```

- **Fixation:** a new token is issued at every sign-in, and a token chosen by an attacker can never match a stored digest.
- **Cookie flags:** `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=7 days`. `Secure` is set when `NODE_ENV=production`, so plain-HTTP localhost keeps working.
- **Secret:** `SESSION_SECRET` must be at least 32 characters. In production the value from `.env.example` is refused, unless `ALLOW_EXAMPLE_SECRET=1` is set, for an intentional throwaway demo only.
- **Upgrade note:** Phase 1 cookies (`{uid, exp}` + HMAC) are not accepted any more. Everyone signs in once after the upgrade.
- **Supabase mode:** Supabase owns the sessions.
  - Logout calls `signOut({ scope: "local" })`, and "sign out other devices" calls `signOut({ scope: "others" })`.
  - Password change and re-authentication run through Supabase and are not built here: the endpoints return `USE_SUPABASE_AUTH`, and the Profile security section is hidden.
  - **Not verified against a live Supabase project.**

## 4. Authorization model

Authorization is enforced in three layers. Each layer independently refuses what it does not allow.

1. **Route guards** (`src/lib/server/auth.ts`): `requireUser`, `requireMember`, `requireHouseholdAdmin`, `requireSystemAdmin`, `requireRecentAuth`, plus `requirePageUser` and `requireSystemPageUser` for pages. `tests/unit/route-guards.test.ts` fails if any API route lacks a guard and is not on the public allowlist.
2. **Household scoping:** the household id always comes from the caller's server-side membership (`u.membership.householdId`), never from the request. Sensitive request bodies use `.strict()` schemas, so an injected `householdId` or `role` field is rejected with 422.
3. **Database:** user queries run as role `authenticated` (no BYPASSRLS, owns no tables), so RLS applies to every read. Every write goes through a SECURITY DEFINER function that re-checks `is_household_admin()` / `is_household_member()` against `auth.uid()`. Direct table writes are not granted.

### Permission matrix

✔ = allowed; — = refused (401, 403 or 404, plus an audit entry for management actions).

| Capability | Visitor | Signed in, no household | Member | Household admin | System admin* | Device |
|---|---|---|---|---|---|---|
| Register, sign in, reset password | ✔ | ✔ | ✔ | ✔ | ✔ | — |
| Change password, sign out other devices, re-authenticate | — | ✔ | ✔ | ✔ | ✔ | — |
| Create a household | — | ✔ (verified email) | — (one household per account) | — | — | — |
| Accept an invitation | — | ✔ (verified email that matches the invitation) | — | — | — | — |
| Home, alerts, history, Safety & Help, profile | — | — | ✔ | ✔ | — | — |
| Acknowledge an alert; request a shut-off | — | — | ✔ (own household) | ✔ (own household) | — | — |
| Practice simulations (virtual device) | — | — | ✔ (own household) | ✔ (own household) | — (lab devices only) | — |
| Leave the household | — | — | ✔ | only after a transfer, or as the last person (archives the household) | — | — |
| Accept or decline an administrator transfer | — | — | ✔ (only if they are the proposed member) | — | — | — |
| Invite, regenerate or revoke invitations; remove members | — | — | — | ✔ (own household) | — | — |
| Rename the household; set research consent; admin seat choice | — | — | — | ✔ (own household) | — | — |
| Propose or withdraw an administrator transfer | — | — | — | ✔ (password re-entry within 10 min to propose) | — | — |
| Pair, rename or unpair devices; household analytics; activity log | — | — | — | ✔ (own household) | — | — |
| Engineering console: device telemetry, lab, provisioning, retention | — | — | — | — | ✔ | — |
| Telemetry, events, commands for its own device id | — | — | — | — | — | ✔ |

*A system administrator who is also a household member gets the member or admin rights of that one household as well. System administrators can read device-level engineering data (devices, readings, alerts, commands) through RLS. They cannot read household names, member profiles, emails or invitations, and there is no impersonation feature.

## 5. Rate limiting (`src/lib/server/ratelimit.ts`)

The limiter is fixed-window and stored in `public.rate_limits`, using an atomic `INSERT … ON CONFLICT DO UPDATE` (concurrency-safe). Storage stays bounded: windows older than a day are pruned opportunistically and by `purge_old_readings()`. Responses are `429 RATE_LIMITED` with `Retry-After`.

| Action | Per account / email | Per source† |
|---|---|---|
| Sign-in failures | 10 / 15 min per email, or per email + source with `TRUST_PROXY=1` (unknown emails counted identically) | 30 / 10 min |
| Registration | 3 / h per email | 10 / h |
| Password-reset request | 3 / h per email | 5 / 15 min |
| Password-reset submission, email verification | — (single-use tokens) | 20 / 15 min, 30 / 15 min |
| Resend verification | 3 / 15 min per user | — |
| Password re-entry, password change | 5 failures / 15 min per user | — |
| Invitation create or regenerate | 20 / h per administrator | — |
| Invitation acceptance | 10 / 15 min per user | — |
| Administrator transfer proposal / response | 5 / h; 10 / 15 min | — |
| Household creation | 10 / h per user | — |
| Device pairing | 5 failed codes / 15 min per user (in `pair_device()`) | — |
| Device API | 120 / min per device | — |

†`X-Forwarded-For` is trusted only with `TRUST_PROXY=1`, which should be set only behind a proxy that overwrites the header (e.g. Vercel). Otherwise all clients share the source key `direct`, whose limits are multiplied by 10 so one client cannot lock everyone out. The per-account limits are what stop brute force.

**Lockout behaviour (honest statement).** Phase 1.1 locked an *existing* account for 15 minutes after 5 failures. That revealed which emails were registered and let anyone lock out a known user. Phase 2 removes the stored lock and the enumeration: unknown emails are limited identically, and nothing is written to the account.

However, after 10 failures in a window, sign-in for that email is refused for the rest of the 15 minutes, even with the correct password. So:
- **Without `TRUST_PROXY=1`:** someone who knows an email can keep it blocked by sending about 10 bad attempts every 15 minutes. This is a temporary, renewable lockout (denial of service), and it remains a limitation.
- **With `TRUST_PROXY=1`:** failures are counted per email **and** client source, so an attacker elsewhere cannot block the person.
- **Future options:** CAPTCHA after repeated failures, or an emailed one-time sign-in link that bypasses the failure bucket.

The **emergency shut-off** (`request_shutoff`) has no authentication-style rate limit. It is idempotent per device: repeated or concurrent requests converge on one open command. It is authorized by household membership.

## 6. Passwords and tokens

- **Hashing:** scrypt with N=2^16, r=8, p=1 (64 MiB), and a 16-byte salt per password.
  - Parameters are stored in the hash: `scrypt$N,r,p$salt$key`.
  - Phase 1 hashes (N=2^14) still verify and are re-hashed on the next successful sign-in.
  - Stored parameters are bounded (N ≤ 2^17), so a tampered row cannot exhaust memory.
- **Policy:** 8–128 characters with at least one letter and one number. Long passphrases are allowed; there are no composition rules beyond that.
- **Verification tokens:** 256-bit, digest stored, single use, 24 h.
- **Reset tokens:** 256-bit, digest stored, single use, 1 h. Only the newest link works, and a successful reset revokes every session.
- **Invitation tokens:** 256-bit, digest stored, bound to an email, single use, 72 h. Regenerating replaces the digest, so the old link stops working.
- **Pairing codes:** 8 characters from a 32-symbol alphabet, digest stored, single use, expiring, with failed attempts rate-limited.
- **Error privacy:** messages never reveal whether an email exists, and server errors never return stack traces or SQL (`INTERNAL_ERROR`). Malformed ids answer 404.
- **MFA (future):** recommended as optional TOTP for household administrators and mandatory for system administrators before production (Phase 8). Not implemented.

## 7. Request hardening (`src/lib/server/api.ts`, `next.config.ts`)

- **CSRF:** state-changing requests need a same-origin `Origin` header and are refused if `Sec-Fetch-Site: cross-site`. This sits on top of `SameSite=Lax` cookies. No GET request changes household or account state. `GET /api/cron/offline-check` opens offline alerts but requires `CRON_SECRET`.
- **Body size:** 32 KB for JSON bodies; 256 KB for device and simulation routes. Requests that declare a larger `Content-Length` are refused before the body is read, and the actual byte length is checked too.
- **Validation:** zod at every boundary. Sensitive updates use `.strict()` allowlists.
- **Caching:** all API responses are `Cache-Control: private, no-store`. Invitation and auth pages are `no-store` with `Referrer-Policy: no-referrer`, because tokens appear in their URLs. The service worker never caches `/api/*` or page navigations, only static assets and the offline page.
- **Redirects:** `safeNext()` (`src/lib/safe-redirect.ts`) is used by the login page, the login form, registration and the Supabase callback. It rejects absolute URLs, `//`, any backslash, control characters and encoded variants.
- **Audit:** rejected management attempts are written to the caller's household audit log (`managementAction()`).

## 8. Device identity and pairing

- Physical devices authenticate with their own bearer secret. Virtual devices cannot authenticate at all (`kind <> 'physical'` is refused).
- Commands are fetched and acknowledged only for the authenticated device's id. An acknowledgement for another device's command is rejected as `unknown_command`, without revealing that the command exists.
- `pair_device()` locks the pairing-token row, so two households racing with the same code produce exactly one pairing (forced-overlap test). The function also refuses:
  - devices already paired;
  - a second active device of the same kind in one household.
- Unpairing revokes the device credential, so a replaced unit cannot keep posting.
- Device secrets are shown once, at provisioning in the engineering console, and never to household members. They are stored as SHA-256 digests. The protocol is bearer-token, not HMAC, so a digest is appropriate.
- Commands and alerts must carry their device's current household (`HOUSEHOLD_MISMATCH` trigger).
- No physical valve was operated during Phase 2 testing.
