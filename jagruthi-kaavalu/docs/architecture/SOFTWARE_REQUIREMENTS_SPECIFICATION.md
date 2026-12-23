# Software requirements specification

## Purpose and scope

Household LPG leak monitoring with family alerts and a shut-off request path, for an RVCE 5th-semester EL prototype (SDG 9). Scope: ESP32 firmware, a web/PWA app for three roles, a PostgreSQL backend, a simulator and an offline ML study. Out of scope: certified gas detection, real concentration measurement, physical valve operation until validated, native mobile apps.

## Users

Household user (up to 3 per household), household administrator (exactly 1), system administrator / engineer (assigned server-side).

## Functional requirements

| ID | Requirement | Where |
|---|---|---|
| F1 | Email/password registration with verification, login, logout, password reset | `/auth/*`, `src/lib/server/auth.ts` |
| F2 | Google sign-in | Supabase mode (pending live test) |
| F3 | Create household; admin role assigned atomically | `create_household` |
| F4 | Invite by email with expiring, email-bound, single-use link; cap 1 admin + 3 members including pending | `create_invitation`, `accept_invitation` |
| F5 | Remove member, revoke invitation, transfer admin, leave household (admin must transfer first) | functions + Family page |
| F6 | Pair physical device by single-use code; add virtual device; rename; replace (unpair + revoke credential) | Device page |
| F7 | Ingest batched telemetry with duplicate, gap, clock and validity handling | `/api/device/telemetry` |
| F8 | Immediate device events for warnings, faults and local actions | `/api/device/events` |
| F9 | Home status with freshness rules and no false "safe" | `deriveHomeState` |
| F10 | Alert fan-out: in-app for all members, Web Push where subscribed, in each member's language | `notifications.ts` |
| F11 | Emergency screen with shut-off request, acknowledgement and safety steps | `EmergencyOverlay` |
| F12 | Command lifecycle with idempotency, expiry, nonce-verified acknowledgement | `device_commands`, `commands.ts` |
| F13 | History timeline with date filters | `/app/history` |
| F14 | Household analytics: temperature, humidity, warnings/day, availability, acknowledgement times | `/app/manage/analytics` |
| F15 | Engineer console: diagnostics, live telemetry, analysis, events, data collection with CSV export and labels, simulation lab, AIML results, audit | `/system/*` |
| F16 | 25 deterministic scenarios, replay of recorded CSV, custom input, speed control | simulator |
| F17 | Page-specific guided tours for all roles, replayable, progress saved | `Tour` |
| F18 | English, Kannada, Hindi everywhere, chosen per person, available before login | next-intl |
| F19 | Installable PWA with offline safety page | manifest, `sw.js`, `/offline` |
| F20 | Local ML training with provenance and limitations, imported for display | `ml/` |

## Non-functional requirements

₹0 software/cloud cost; WCAG AA contrast, keyboard access, reduced motion, 48 px touch targets; mobile-first; tenant isolation in the database; local protection independent of the cloud; deterministic simulation; documented limitations.

## Acceptance criteria

See PROJECT_PROGRESS.md for the item-by-item status against section 31 of the brief.
