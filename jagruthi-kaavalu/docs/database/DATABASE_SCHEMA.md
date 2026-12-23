# Database schema

Migrations: `supabase/migrations/2026112900000{1..5}_*.sql`. Local-only shim (roles, `auth.users`, `auth.uid()`, local credentials, mailbox): `supabase/local/0000_local_auth_shim.sql`.

All IDs are UUIDs (readings and logs use bigserial for volume). All timestamps are `timestamptz` stored in UTC and shown in Asia/Kolkata.

```mermaid
erDiagram
  auth_users ||--|| profiles : "trigger creates"
  profiles ||--o| user_preferences : has
  profiles ||--o{ tutorial_progress : has
  households ||--|{ household_members : "1 admin + up to 3"
  profiles ||--o| household_members : "one household"
  households ||--o{ household_invitations : "hashed token, reserves slot"
  households ||--o{ devices : "1 physical + 1 virtual active"
  devices ||--o{ device_credentials : "sha256 secret"
  devices ||--o{ device_pairing_tokens : "single use"
  devices ||--|| device_status : latest
  devices ||--o{ sensor_readings : "physical only"
  devices ||--o{ test_sessions : research
  test_sessions ||--o{ sensor_readings : tags
  test_sessions ||--o{ experiment_labels : labels
  devices ||--o{ calibration_history : baselines
  devices ||--o{ alert_events : raises
  alert_events ||--o{ alert_acknowledgements : "per user"
  devices ||--o{ device_commands : "SHUT_OFF"
  device_commands ||--o{ command_acknowledgements : "accepted or rejected"
  profiles ||--o{ notification_subscriptions : "web push"
  alert_events ||--o{ notification_logs : "per user, channel"
  devices ||--o{ simulation_sessions : "virtual only"
  simulation_sessions ||--o{ simulation_readings : "SIMULATED / REPLAY"
  simulation_sessions ||--o{ simulation_events : timeline
  model_registry ||--o{ model_predictions : results
  test_sessions ||--o{ research_exports : "CSV export log"
```

## Tables (27 entities from the brief, plus `pairing_attempts`, `rate_limits`)

| Table | Key constraints |
|---|---|
| profiles | PK = auth user id; `system_role` not updatable by `authenticated` (column grant covers only `display_name`, `locale`) |
| user_preferences, tutorial_progress | owner-only RLS |
| households | name 2-60 chars; `research_consent` default false |
| household_members | PK (household, user); `unique(user_id)`; partial unique: one admin per household; trigger caps at 4 under row lock |
| household_invitations | `token_hash` unique (64-char SHA-256); partial unique (household, email) where pending |
| devices | serial pattern `JK-…`; partial unique one active device per kind per household; virtual devices can never be marked hardware-validated |
| device_credentials | one live credential per device (partial unique on `revoked_at is null`) |
| device_pairing_tokens | hashed code, expiry, single consumption |
| device_status | one row per device; nullable fields mean "unknown / not implemented" |
| sensor_readings | `unique(device, boot_id, sequence)` for duplicate detection; ADC 0-4095 checks; `data_source` limited to REAL / REAL_DURING_SOFTWARE_SIM; trigger: physical devices only |
| alert_events | one active alert per (device, type); `is_simulation` must equal device kind (trigger) |
| device_commands | unique (device, idempotency_key); one open SHUT_OFF per device; forward-only status trigger; `is_simulation` must match device kind |
| simulation_sessions / readings / events | virtual devices only (trigger); one running session per device; `last_tick_at` |
| model_registry | unique (name, version); provenance and limitations are NOT NULL |
| audit_logs | actor, household, action, outcome ok/rejected, allow-listed details |

## Functions (SECURITY DEFINER, `search_path = public`)

`create_household`, `create_invitation`, `revoke_invitation`, `preview_invitation`, `accept_invitation`, `remove_member`, `leave_household`, `transfer_admin`, `pair_device`, `create_virtual_device`, `rename_device`, `unpair_device`, `acknowledge_alert`, `request_shutoff`, `set_research_consent`, `purge_old_readings`, `my_email_verified`, plus RLS helpers `is_household_member`, `is_household_admin`, `is_system_admin`, `current_household_id`. Each checks `auth.uid()` and raises a stable error code (`HOUSEHOLD_FULL`, `FORBIDDEN`, …) that the API maps to HTTP status and translated text.

## RLS summary

| Data | Household member | Household admin | System admin |
|---|---|---|---|
| Own profile, prefs, tutorials | read/write own | same | same |
| Household, members, family profiles | read | read | none |
| Invitations | none | read | none |
| Devices, status, alerts, commands, readings | own household | own household | all devices (household shown as a one-way hash) |
| Research sessions, labels, models, exports | none | none | read |
| Audit log | none | own household | all |
| Credentials, pairing tokens, subscriptions, rate limits | none | none | none (server only) |

No role can write tables directly except own profile name/locale, preferences and tutorial progress. Everything else goes through the functions above or authenticated device endpoints.

## Retention

`purge_old_readings(days)` (default 30) removes physical readings outside "keep full resolution" sessions and old simulation sessions, and clears old rate-limit windows. Charts read downsampled buckets.

## Seeds

`scripts/seed.ts` creates demo accounts, one household, one pending invitation, a virtual device and one unpaired physical device identity. It inserts no sensor readings. The recorded reference values from earlier testing are kept as a labelled summary in `ml/data/reference_seed.csv`, not as fake telemetry.
