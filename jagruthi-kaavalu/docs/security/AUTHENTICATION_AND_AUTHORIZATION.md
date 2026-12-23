# Authentication and authorization

## Modes

| | `AUTH_MODE=local` (default, verified) | `AUTH_MODE=supabase` (implemented, live test pending) |
|---|---|---|
| Email + password | scrypt (N=16384, r=8, p=1), 5 failures lock 15 min | Supabase Auth |
| Google | not available (UI says so) | `signInWithOAuth('google')` → `/auth/callback` |
| Email verification | single-use token (24 h), hashed, via local mailbox | Supabase confirmation email |
| Password reset | single-use token (1 h), hashed; success also verifies the email | Supabase recovery |
| Session | HMAC-signed HttpOnly cookie, SameSite=Lax, Secure in production, 7 days | Supabase cookies via `@supabase/ssr` |

Registration responds the same way whether the email exists, and password reset never reveals whether an account exists.

```mermaid
sequenceDiagram
  participant U as User
  participant A as App
  participant DB as Postgres
  U->>A: register (name, email, password, language)
  A->>DB: auth.users + credential + verify token (hash)
  A-->>U: "check your email" (local mailbox in demo)
  U->>A: open /auth/verify?token=…
  A->>DB: consume token, set email_confirmed_at
  U->>A: create household → pair device or add virtual → invite family
```

## Roles

`profiles.system_role` is `user` or `system_admin`. It cannot be set by users (no column grant) and there is no self-registration path; promote engineers with SQL or `SYSTEM_ADMIN_EMAILS` + `npm run db:seed` locally. Household role (`admin` / `member`) lives in `household_members`.

Every request reloads the user, role and membership from the database, so removal and role changes take effect immediately (integration-tested). Server components redirect by role; API routes call `requireUser`, `requireMember(adminOnly)` or `requireSystemAdmin`; the database enforces the same rules again through RLS and function checks.

System admins get engineering data only. They cannot see household names, members, invitations or profiles, cannot request shut-off on household devices, and cannot run simulations on household virtual devices. They run scenarios on a separate lab virtual device.

## Invitations

```mermaid
sequenceDiagram
  participant Ad as Household admin
  participant A as App
  participant DB as Postgres
  participant I as Invitee
  Ad->>A: invite(email)
  A->>DB: create_invitation(hid, email, sha256(token)) [locks household; members+pending < 4]
  A-->>Ad: link /invite/<token> (+ email in local mode)
  I->>A: open link, log in / register with that email, verify
  A->>DB: accept_invitation(sha256(token)) [locks; pending, not expired, email matches verified account, not in another household]
  DB-->>A: membership created atomically, invitation accepted
```

Tested: duplicate pending invitation, fourth member, 8 concurrent invitations (exactly 3 succeed), concurrent acceptance plus direct insert (fifth account blocked), wrong email, unverified email, replay, expiry, revocation freeing a slot, user already in another household.

## Devices

Device requests use `Authorization: Bearer <device uuid>.<secret>`. The secret is shown once at provisioning (engineer console or seed) and stored as SHA-256. Unpairing revokes the credential; secrets can be rotated. Pairing codes are hashed, single-use and expiring, with 5 failed attempts per 15 minutes per user.

## CSRF, rate limiting, headers

State-changing requests from browsers must come from the same origin (checked against the `Host` header) on top of SameSite=Lax cookies. Device clients send no Origin and authenticate with bearer secrets. Rate limits are stored in Postgres, so they work across serverless instances. Security headers: `X-Frame-Options: DENY`, `nosniff`, strict referrer policy, restrictive permissions policy.
