# Household analytics — authorization and data protection

Phase 3 adds read-only analytics, an activity timeline, a printable report and CSV exports
for the **household administrator**. This document lists who can see what, how it is
enforced, and how it is tested. It builds on `docs/security/PHASE2_SECURITY_ARCHITECTURE.md`.

## Who can see what

| Capability | Household administrator | Household member | Other household | Not signed in |
|---|---|---|---|---|
| Overview, Analytics, Device, Activity, Reports pages | own household | redirected to `/app` | own household only | redirected to login |
| `GET /api/household/analytics` | 200 | 403 | own household only | 401 |
| `GET /api/household/activity` | 200 | 403 | own household only | 401 |
| `GET /api/household/export/{dataset}` | 200 (CSV) | 403 | own household only | 401 |
| Push readiness per member (counts/booleans) | yes | no (`FORBIDDEN`) | no | no |

## Enforcement layers

```mermaid
flowchart LR
  A[Request] --> B["route(): CSRF origin check,<br/>no-store, body limits"]
  B --> C["requireHouseholdAdmin()<br/>(before any parsing)"]
  C --> D[parse + validate period /<br/>cursor / dataset]
  D --> E["rate limit<br/>(analytics 120/min, export 30/h)"]
  E --> F["asUser(): role authenticated<br/>+ RLS policies"]
  F --> G[household id from<br/>server-side membership]
```

1. **Authority before validation.** The handlers call `requireHouseholdAdmin()` first and parse
   query parameters afterwards, so a member always receives 403 (not 422) and cannot probe
   validation behaviour.
2. **No client-supplied household id.** Every query uses `user.membership.householdId` from the
   session; request parameters only choose the period, filter, cursor or dataset.
3. **RLS on every read.** Queries run as role `authenticated`. Policies limit readings, alerts,
   acknowledgements, commands and practice data to the member's household; notification logs and
   audit logs to the household administrator (or the member's own notification rows).
   Migration 0008 rewrote these policies for performance with identical meaning; the Phase 2
   isolation tests and the Phase 3 tests run against the rewritten policies.
4. **Readiness function.** `household_notification_readiness(p_household)` is SECURITY DEFINER,
   raises `FORBIDDEN` unless the caller administers that household, is not executable by
   `anon`, and returns `(user_id, active_subscriptions, push_enabled)` only, never endpoints
   or keys.
5. **Device secrets.** Device serials are redacted in analytics payloads (`JK-P…ABC`); device
   credentials, pairing codes, invitation tokens and session tokens are never selected.
6. **Account events stay private.** The activity timeline excludes `auth.*` events (sign-ins,
   password changes).

## CSV exports

| Control | Implementation |
|---|---|
| Authorization | administrator of the caller's own household, checked per request |
| Scope | household id from membership + RLS; period validated (≤ 31 days) |
| Size | at most 50,000 rows per file, otherwise 413 `EXPORT_TOO_LARGE` |
| Formula injection | text cells starting with `= + - @`, tab or CR are prefixed with `'`; quoting per RFC 4180; numbers and dates written as values |
| Caching / sharing | `Cache-Control: private, no-store`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`; generated on demand, never stored, no public URL |
| Abuse | 30 exports per administrator per hour |
| Audit | `household.export` row with dataset name and row count only |
| Content | raw ADC labelled as such (column `mq6_raw_adc_0_4095`), provenance column for alerts, normalised notification reasons (no raw provider messages), no endpoints, tokens or credentials |

## Tests

| Test | What it proves |
|---|---|
| `tests/integration/analytics.test.ts` "isolation and roles" | another administrator sees none of A's readings; readiness is FORBIDDEN for another household's administrator and for a member; members cannot read `notification_subscriptions` |
| `tests/integration/migration-upgrade.test.ts` | Phase 2 → 3 upgrade keeps data; `anon` cannot execute the readiness function |
| `tests/e2e/phase3-analytics.spec.ts` "analytics API" | 401 when signed out; 403 for a member on all analytics, activity and export endpoints, even with invalid parameters; 422 for invalid, impossible, too-long, future periods and unknown sources; no-store; serial redacted; no secret-like fields; household E sees nothing from D; invalid cursor 422 |
| `tests/e2e/phase3-analytics.spec.ts` "CSV exports" | unknown dataset 404; too-long period 422; headers; formula neutralised; other household gets a header-only file; exports audited |
| `tests/e2e/household-security.spec.ts` | member gets 403 on `/api/household/analytics` (kept from Phase 2) |
| `tests/unit/route-guards.test.ts` | every API route has an authentication guard |

## Known limits

- Isolation is shared-schema RLS, not physically separate databases per household.
- `asService()` uses the server's own (superuser) connection; Phase 3 uses it only to write the
  export audit row.
- Rate limits use fixed windows in the `rate_limits` table (as in Phase 2); they limit volume per
  administrator, not concurrent heavy queries.
