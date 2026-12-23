# Household status engine (Phase 5)

Code: `src/lib/domain/status.ts` (server state, unchanged since Phase 1), `src/lib/domain/household-status.ts`
(Phase 5 evaluation), `src/components/StatusProvider.tsx` (one poller per tab), `src/components/household/StatusHero.tsx`.
Tests: `tests/unit/phase5-domain.test.ts` (evaluation, precedence, recommendations, push policy) and `tests/unit/status.test.ts` (server state).

The engine is pure and deterministic. It does not compute a score or a probability. It never infers gas
concentration, and it never shows "Monitoring active" without fresh data from a server it could reach.

## Two layers

1. **Server state** (`deriveHomeState`, computed in `householdStatus()` on every poll). It uses only what the
   database records: the device, its last contact, sensor validity flags, warm-up, the latest command and
   unresolved alerts.
2. **Phone-side evaluation** (`evaluateHousehold`). It combines the server state with what this phone
   knows about its own connection, and splits the result into independent dimensions. That way no single
   fact can hide another.

```mermaid
flowchart TD
  subgraph Server["Server (per 4 s poll) — /api/household/status"]
    D[(devices / device_status)] --> HS[deriveHomeState]
    A[(alert_events unresolved)] --> HS
    C[(device_commands latest)] --> HS
    HS --> P[HouseholdStatus + serverTime]
  end
  subgraph Phone["Phone — StatusProvider"]
    P -->|usePoll: one request at a time,<br/>back-off to 30 s, stop on 401/403/404| E[evaluateHousehold]
    N[navigator.onLine, last error code,<br/>last successful refresh] --> E
    E --> H[hero: one headline]
    E --> M[monitoring]
    E --> I[incident]
    E --> AP[application]
    E --> V[valve]
    E --> PR[provenance]
  end
  H --> UI[StatusHero, EmergencyOverlay, navigation marker]
```

## Dimensions

| Dimension | Values | Meaning |
|---|---|---|
| monitoring | active, unavailable, warming_up, invalid_sensor, offline, not_configured, unknown_from_here | What the device's evidence currently supports. `unknown_from_here` means this phone cannot refresh, so it cannot know. |
| incident | none, advisory, warning, urgent | Highest severity among unresolved alerts. Genuine incidents take priority over practice. |
| application | online, browser_offline, server_unavailable, tenant_unavailable, session_expired, access_revoked | Whether this phone can refresh. A success older than 45 s (`APP_FRESH_MS`) counts as `server_unavailable`. |
| valve | no_device, not_installed, no_report, open, closed, stale, requested, device_reported, failed, expired, unconfirmed | The latest command outcome first, otherwise the device's own last report. The word "verified" never appears: there is no position sensor. |
| provenance | physical, device_test, practice, demonstration | Where the evidence comes from. Practice means a virtual device. Demonstration means a demonstration household. |

## Headline ("hero") precedence

Highest first. This is implemented exactly as listed in `evaluateHousehold`:

1. A recorded, unresolved, **non-practice** possible leak → `possible_leak`. Nothing hides it, including
   connection problems: the incident was recorded, and the person must still be told to act.
2. This phone cannot refresh → that application state (`browser_offline`, `server_unavailable`,
   `tenant_unavailable`, `session_expired`, `access_revoked`). The last recorded state is no longer
   evidence of the present.
3. A practice (virtual-device) possible leak → `possible_leak` with provenance `practice` (blue, labelled).
4. The server's state: shut-off requested / reported / unverified, offline, sensor fault, unavailable,
   warming up, no warning.
5. A practice run on a virtual device with no incident → `practice`.

```mermaid
flowchart TD
  S{Server reachable<br/>and data ≤ 45 s old?}
  G{Unresolved genuine<br/>POSSIBLE_LEAK?}
  G -->|yes| PL[possible_leak — urgent, red]
  G -->|no| S
  S -->|no| APPS[application state:<br/>offline / server / household DB /<br/>session / access]
  S -->|yes| PR{Practice<br/>POSSIBLE_LEAK?}
  PR -->|yes| PPL[possible_leak — practice, blue]
  PR -->|no| SV[server state:<br/>shut-off states → offline → sensor fault →<br/>unavailable → warming up → no warning]
  SV --> PRA{practice running and<br/>state is no_warning/warming_up?}
  PRA -->|yes| PRACT[practice]
  PRA -->|no| SV2[server state as headline]
```

## Definitions shown to people

| Headline | Shown when | It does **not** mean |
|---|---|---|
| Monitoring active (`no_warning`) | The device reported recently, the gas sensors are valid, nothing is unresolved, and the phone refreshed within 45 s | that the home is safe. The text says sensors are experimental and do not guarantee safety. |
| Monitoring unavailable | No device data the app can use, or an idle virtual device | that nothing is wrong |
| Device offline | Last contact is older than max(90 s, 3 × the device's upload interval) (`staleAfterMs`), or the device itself reported OFFLINE/LINK_DOWN | that gas is off or on |
| Sensor problem | `SENSOR_FAULT` alert or MQ-6/MQ-2 validity flag false | a leak, or no leak |
| Warming up | The device reports that its sensors are warming up | that it is monitoring |
| Possible gas leak | An unresolved `POSSIBLE_LEAK` alert | a confirmed leak or a measured concentration |
| Shut-off requested | A command is REQUESTED, AUTHORIZED, QUEUED or DELIVERED and not past its deadline | that the valve moved |
| Device reported shut-off, not verified | EXECUTED or ACKNOWLEDGED on a physical device | that gas is physically off (no position sensor) |
| Cannot refresh / household database unavailable / signed out / access removed | The phone's own request failed (classified from the error code) | anything about the device |

Server-side safeguards that predate Phase 5 (Phase 5 adds the expiry handling):
- A command still REQUESTED/AUTHORIZED/QUEUED after its deadline is shown as EXPIRED.
- A command DELIVERED but never confirmed after its deadline is shown as UNCONFIRMED (`queries.ts`).

## Freshness facts on Home

Home shows four separate times, because they answer different questions:
- last device contact;
- last valid gas reading;
- this phone's last refresh;
- last reported gas-supply state.

A device can be in contact while its gas sensors are invalid; the page says so.

The first render uses the payload's `serverTime` for both clocks, so server and browser HTML match. This
fixes React hydration error #418, found in Phase 5 verification.

## Polling rules (`src/hooks/usePoll.ts`)

- One request at a time. A later request always wins (sequence guard), so an older response can never
  overwrite newer data.
- Requests are aborted on unmount or path change.
- Back-off ×2 on failure, at most 30 s; back to 4 s after a success.
- Immediate refresh on visibility, focus and `online`.
- Polling stops on 401/403/404, where retrying cannot help, and the UI shows that state.
- The last good value is kept, with `lastOk` and `error`, so old data is never presented as current.
