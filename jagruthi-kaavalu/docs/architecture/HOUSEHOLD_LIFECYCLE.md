# Household lifecycle: creation, seats, invitations, transfer, leaving

All rules below are enforced in the database (`supabase/migrations/20261129000006_phase2_household_security.sql`) and mirrored in the API and UI.

## Capacity model

- **3 family seats** plus exactly **one administrator**.
- The administrator either manages without a seat (`occupies_seat = false`, the household's 4th identity) or is also one of the 3 family members (`occupies_seat = true`). The administrator chooses this on the Family screen, with "I am also one of the family members".
- Members always occupy a seat.
- **Pending, unexpired invitations reserve a seat** until they are accepted, revoked or expire. Acceptance re-checks seats under the household lock anyway.
- The administrator can always use every household safety feature (Home, Alerts, History, Safety & Help, Profile, notifications), whether or not they hold a seat. The seat choice only affects capacity, and uses one account and one identity.
- A household administrator is not a system administrator.

| Scenario | Result |
|---|---|
| A: admin (no seat) + 3 members | valid |
| B: admin (seat) + 2 members | valid |
| C: two administrators | refused (unique index; a transfer swaps roles atomically) |
| D: admin + 4 members | refused (`HOUSEHOLD_FULL`) |

Existing households keep their administrators as "manage only", so every household that was valid under the earlier "4 accounts" rule stays valid.

## Household creation

```mermaid
sequenceDiagram
  participant U as Verified user
  participant API as POST /api/household
  participant F as create_household()
  U->>API: { name }  (strict schema, rate limited)
  API->>F: as authenticated, auth.uid() = user
  F->>F: email verified? normalise whitespace, 2-60 chars
  F->>F: same name created by this admin < 10 min ago? return it (duplicate submit)
  F->>F: already in a household? ALREADY_IN_HOUSEHOLD
  F->>F: insert households + household_members(admin) + audit (one transaction)
  F-->>U: household id
```

A failure at any step rolls back the whole transaction, so no orphan household can exist.

## Invitation lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: create_invitation (admin, seat free, 72 h, token digest stored)
  pending --> accepted: accept_invitation (verified, matching email, seat check under lock)
  pending --> revoked: revoke_invitation (admin)
  pending --> expired: expiry passes (marked lazily)
  pending --> pending: regenerate_invitation (new digest, new 72 h; old link dies)
  expired --> pending: regenerate_invitation (needs a free seat)
  accepted --> [*]
  revoked --> [*]
```

- Recipients cannot choose their role (always `member`) or the target household; both come from the invitation row.
- An archived household's invitations behave as "not found".
- If the inviting administrator later transfers authority, pending invitations remain valid, because they belong to the household. The new administrator sees and manages them.
- Local mode delivers the link to the local mailbox (`/dev/mailbox`) and says so. It never claims an internet email was sent.

## Administrator transfer

```mermaid
sequenceDiagram
  participant A as Administrator
  participant M as Member (recipient)
  participant DB as PostgreSQL
  A->>DB: POST /api/auth/reauth (password)  → session.reauth_at = now
  A->>DB: POST /api/household/members/{M}/transfer  (requires reauth < 10 min)
  DB->>DB: initiate_admin_transfer: lock household, M is a verified member, no other pending → pending (48 h)
  M->>DB: POST /api/household/transfers/{id} { accept: true }
  DB->>DB: respond_admin_transfer: lock household, still pending and unexpired, A still admin, M still member
  DB->>DB: demote A (member, takes a seat) → promote M (takes A's seat choice) → assert 1 admin, <=3 seats
  DB-->>A: next request: A has member rights only
```

- **Alternatives:**
  - Decline, which marks it declined.
  - The administrator withdraws, which marks it cancelled.
  - The 48 hours pass, which marks it expired.
  - The recipient is removed or leaves, or the administrator leaves, which cancels it.
- **Concurrency:** only one pending transfer per household (unique index and lock). Acceptance racing a cancellation yields exactly one outcome.
- **Abandoned household:** there is deliberately no system-administrator takeover. If an administrator disappears, the documented recovery is manual and out-of-band, done by the operator with database access:
  1. Verify the identity of a remaining member.
  2. Run the transfer swap directly in a reviewed SQL session.
  3. Record it in the audit log.
- **Supabase mode:** the re-authentication step needs a fresh Supabase sign-in (`last_sign_in_at` within 10 minutes). This path is **unverified**.

## Leaving, removal, deletion

| Operation | Who | Effect |
|---|---|---|
| Leave household | member | Membership removed, push subscriptions revoked, pending transfers involving them cancelled. Account kept. |
| Leave household | administrator, with others present | Refused (`TRANSFER_REQUIRED`); transfer first |
| Leave household | administrator, alone | Household **archived** (`archived_at`): devices released, pending invitations revoked, history kept. Account kept. |
| Remove member | administrator | As "member leaves", initiated by the administrator. The member's existing sessions lose household access on their next request. Account kept. |
| Delete account | — | Not supported (Phase 2 scope). It would need a retention decision for audit and research data; see `docs/database/DATA_RETENTION.md`. |

## Device pairing (ownership)

```mermaid
sequenceDiagram
  participant D as ESP32 (bearer secret)
  participant A as Household admin
  participant DB as PostgreSQL
  D->>DB: POST /api/device/pairing-code → code digest stored, expires
  A->>DB: POST /api/household/devices/pair { code }
  DB->>DB: pair_device: admin? failed-attempt limit, lock token row, unused and unexpired,
  DB->>DB: device not revoked or already paired, no active device of that kind in the household
  DB-->>A: device.household_id = admin's household; token consumed; audited
```
