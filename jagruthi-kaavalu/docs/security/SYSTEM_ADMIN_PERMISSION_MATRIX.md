# System administrator permission matrix (Phase 4)

System administrator authority comes only from `profiles.system_role = 'system_admin'`, read from the
database on every request (`getCurrentUser()`); it is set by `npm run db:seed` from
`SYSTEM_ADMIN_EMAILS` or by an operator with database access. It is never taken from client data,
cookies or Supabase user metadata, and no application function can grant it (`authenticated` may
update only `display_name` and `locale` on its own profile; tested since Phase 2). There is no
impersonation feature.

Every `/system/*` page and `/platform-report` calls `requireSystemPageUser()`; every `/api/system/*`
route calls `requireSystemAdmin()` (enforced by `tests/unit/route-guards.test.ts`); every `platform_*`
database function calls `assert_system_admin()`. A refused API call by a signed-in non-administrator
is recorded as `platform.access_denied`.

```mermaid
flowchart TD
  R[Request] --> S{Session valid?<br/>local_auth.sessions / Supabase JWT}
  S -- no --> U401[401 / redirect to login]
  S -- yes --> P[getCurrentUser: profile + membership from DB]
  P --> G{system_role = system_admin?}
  G -- no --> D[403 + audit platform.access_denied<br/>pages redirect to /app]
  G -- yes --> T[asUser: SET LOCAL ROLE authenticated]
  T --> F[platform_* SECURITY DEFINER<br/>assert_system_admin again in SQL]
  F --> A[aggregates and H-refs only]
```

| Capability | Visitor | User without household | Household member | Household admin | System admin | Device identity | Maintenance worker | Migration identity |
|---|---|---|---|---|---|---|---|---|
| Own account, sessions, password | — | ✓ | ✓ | ✓ | ✓ | — | — | (DB) |
| Own household status, alerts, shut-off request for own device | — | — | ✓ | ✓ | only if also a member | — | — | — |
| Household analytics, family management | — | — | — | own household | only as admin of own household | — | — | — |
| Platform overview, households (H-refs), fleet, analytics | — | — | — | — | ✓ aggregates | — | — | — |
| Household names, member names/emails, invitations | — | — | own household | own household | **✗** (RLS + functions return none) | — | — | (DB) |
| Household login history (`auth.*` audit) | — | — | — | — | **✗** (excluded from platform activity) | — | — | (DB) |
| Raw telemetry of household devices | — | — | own | own | only unpaired lab devices and households that currently consent (migration 0013) | posts own | reads (rollups) | (DB) |
| Hourly summaries (`sensor_hourly`) | — | — | own | own | **✗** direct; coverage evidence via `platform_device_hours` (no sensor values) | — | ✓ | (DB) |
| Per-household incident detail / response behaviour | — | — | own | own | **✗**; counts per H-ref (30 d) and suppressed platform timing | — | — | — |
| Provision devices, rotate secrets, reissue pairing code | — | — | — | — | ✓ (paired rotation needs confirmation; audited) | — | — | — |
| Decommission device | — | — | — | release own device | unpaired devices only | — | — | — |
| Archive / suspend / delete households | — | — | leave | leave/archive (last member) | **✗** none | — | — | (DB) |
| Gas valve shut-off | — | — | own device | own device | **✗** no platform-wide control | executes own | — | — |
| Research data | — | — | — | consent toggle | consented, pseudonymised hourly export with purpose | — | — | (DB) |
| Retention | — | — | — | — | guarded purge button | — | ✓ guarded functions | (DB) |
| Rollup processing / backfill | — | — | — | — | view status only | — | ✓ | ✓ |
| Create roles / databases | — | — | — | — | ✗ | ✗ | ✗ | ✓ (provisioning) |
| Promote to system admin | — | ✗ | ✗ | ✗ | ✗ (no UI or function) | — | — | ✓ (operator) |

**Raw telemetry (changed in Phase 4, migration 0013).** Until Phase 4 the `readings_read` policy let
any system administrator read every household's raw readings (engineering console: live telemetry,
sensor analysis). Now a system administrator sees raw readings only of devices without a household
(lab/provisioning) and of households that currently have research consent, are not archived and are
not demonstration households; withdrawal applies immediately. Device-level 24-hour quality counts (no
values) come from `platform_device_quality()`. Household members are unaffected.
