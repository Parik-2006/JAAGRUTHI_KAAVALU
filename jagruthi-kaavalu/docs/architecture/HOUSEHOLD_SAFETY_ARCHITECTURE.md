# Household safety architecture (Phase 5)

This document covers the normal-user experience added in Phase 5:
- monitoring and incidents;
- the emergency screen and the shut-off command lifecycle;
- family coordination;
- practice;
- offline behaviour and installation;
- how all of this runs under Phase 4.5 tenancy, and what administrators see.

It consolidates the incident-response workflow, family coordination and practice architecture into one
place, to avoid repetitive files. Two topics have their own documents:
- [the status engine](HOUSEHOLD_STATUS_ENGINE.md);
- [notification lifecycle](NOTIFICATION_LIFECYCLE.md).

Security and privacy rules are in [../security/HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md](../security/HOUSEHOLD_SAFETY_PRIVACY_AND_AUTHORIZATION.md).

Everything below describes code that exists on branch `feature/phase-5-intelligent-household-safety`.

## 1. Household monitoring data flow

```mermaid
flowchart LR
  subgraph Device["ESP32 (physical) or virtual device"]
    S[MQ-6 / MQ-2 / DHT] --> FW[firmware detection]
  end
  FW -->|POST /api/device/telemetry<br/>Bearer device token| T[telemetry route]
  FW -->|POST /api/device/events| EV[events route → alert_events]
  T --> R[(sensor_readings, device_status)]
  EV --> AE[(alert_events)]
  AE -->|notifyAlert| NL[(notification_logs:<br/>in_app + push outcome)]
  NL -->|web-push, VAPID| PS[(Browser push service)]
  subgraph Phone
    SP[StatusProvider: GET /api/household/status every 4 s] --> HV[Home / Alerts / Emergency screen]
  end
  R --> Q[householdStatus()] --> SP
  AE --> Q
  DC[(device_commands)] --> Q
```

- Every household read goes through `householdTx(user, fn)`. In shared mode that is the application
  database with RLS. In database mode it is the household's own database.
- The phone never receives sensor ADC values on Home. It receives states and times only.
- "Last valid gas reading" is the time of the latest reading with valid MQ-6 and MQ-2 flags. It is never
  shown as a concentration.

## 2. Incident lifecycle

```mermaid
stateDiagram-v2
  [*] --> active: device event or virtual-device practice<br/>(alert_events.status = active)
  active --> active: member records "seen" / "outside" / "needs assistance"<br/>(never changes status)
  active --> active: shut-off requested (command lifecycle runs separately)
  active --> resolved: the device reports the condition cleared (resolveAlert),<br/>or the practice simulation stops
  resolved --> [*]
```

- **"Seen" is not "resolved".** `record_incident_response` inserts an acknowledgement and/or an
  append-only response row. It never touches `alert_events.status`. The screen states this, and
  `phase5.spec` asserts it against the database.
- The incident detail page (`/app/alerts/[id]`, `incidentDetail()`) shows only recorded events, read from
  the household's tables: the alert's start and end, acknowledgements, self-reported responses, the device's
  command timestamps (requested, delivered, executed or finished) and notification outcomes grouped by
  channel. The History page's timeline uses the `household_timeline` view, which now includes responses.
- There is no administrator "resolve": an incident ends only when the device reports the condition
  cleared, or when a practice simulation stops.
- A gap in the timeline means nothing was recorded, not that nothing happened. The page says so.

## 3. Emergency interface

`src/components/EmergencyOverlay.tsx`, mounted once in the household layout.

```mermaid
flowchart TD
  P[status poll: activeLeak present] --> O{hidden for this incident?}
  O -->|no| D["alertdialog (full screen)<br/>1 leave-first banner<br/>2 what was recorded + device facts<br/>3 'Do this now' steps + tel:1906<br/>4 shut-off request + lifecycle<br/>5 family responses (optional)<br/>6 link: details and timeline"]
  O -->|yes| B[red banner in its own row above the header<br/>tap to reopen]
  D -->|Close / Escape| B
  P -->|incident resolved| X[nothing shown]
  G[genuine incident] -->|"documentElement.dataset.emergency = 'active'"| TT[tours and practice stand aside]
```

Design rules (P5-05) and where they are enforced:

| Rule | Implementation |
|---|---|
| No continuous flashing or looping animation | `.pulse-danger` plays once. `phase5.spec` asserts no element in the dialog has `animation-iteration-count: infinite` (spinners excepted). |
| Leave first | The first line of the dialog (`#em-first`), the Help page banner and the offline guide all lead with "leave the area first". |
| No auto-call | `tel:1906` is an ordinary link the person taps. Tests intercept `tel:` and never follow it. Practice has no `tel:` link at all (an inert button). |
| Closing never cancels protection | Close only minimises to the banner, which stays until the incident is resolved. The banner takes its own row, so header controls stay usable (fixed in Phase 5 verification). |
| Genuine over practice | `activeLeak` prefers a non-simulation alert. `phase5.spec` asserts the dialog shows the genuine incident when both exist. |
| Accessible | `role=alertdialog`, focus moves to the heading once, Escape minimises, focus returns. The Close button's accessible name starts with its visible label (WCAG 2.5.3). |

## 4. Gas shut-off command lifecycle

```mermaid
stateDiagram-v2
  direction LR
  [*] --> REQUESTED: POST /api/commands/shutoff<br/>(member, rate-limited, idempotency key)
  REQUESTED --> AUTHORIZED: request_shutoff() re-checks membership in the DB
  AUTHORIZED --> QUEUED
  QUEUED --> DELIVERED: device collects it (GET /api/device/commands)
  DELIVERED --> EXECUTED: device ack result "executed"
  EXECUTED --> ACKNOWLEDGED: completion acknowledged
  DELIVERED --> FAILED: device ack result "failed"
  QUEUED --> EXPIRED: deadline (2 min) passes
  DELIVERED --> UNCONFIRMED: no result before deadline
  EXECUTED --> [*]
  FAILED --> [*]
  EXPIRED --> [*]
  UNCONFIRMED --> [*]
```

What the phone shows (`src/lib/domain/command.ts`, `ShutoffButton.tsx`):

| Database status | Stage shown | Words |
|---|---|---|
| — (tap while the browser is offline) | not_sent_offline | "Not sent: this phone has no connection. Nothing was saved to send later." Nothing is queued on the phone. |
| REQUESTED / AUTHORIZED | accepted | Request accepted by the server |
| QUEUED | waiting_device | Waiting for the device to collect the request |
| DELIVERED | delivered | The device received the request |
| EXECUTED / ACKNOWLEDGED | device_reported | The device reported that it carried out the request. Physical device: "no valve position sensor… does not prove the gas is physically off". Virtual device: "Simulation: virtual valve closed." |
| FAILED / EXPIRED / UNCONFIRMED | failed / expired / unconfirmed | Specific failure, then "Do not assume the gas is off. Follow the safety steps and call 1906 from outside." |

- Each step states done / current / not yet to assistive technology (`aria-current="step"`).
- There is **no reopen command** in the API, the database or the UI. Phase 5 did not change the firmware
  or the actuation logic. See [../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md](../hardware/PROTOTYPE_SAFETY_LIMITATIONS.md).

## 5. Family coordination

```mermaid
sequenceDiagram
  participant A as Asha (phone)
  participant API as /api/alerts/[id]/respond
  participant DB as household DB (record_incident_response)
  participant R as Ravi (phone)
  A->>API: {status: "acknowledged"}
  API->>DB: membership re-checked; insert acknowledgement (once)
  DB-->>API: recorded / unchanged
  R->>API: {status: "outside"}
  API->>DB: insert response row (append-only)
  Note over DB: incident status unchanged
  A->>A: next 4 s poll: "2 seen · 1 outside · 0 need assistance"
  A->>A: detail page: per-person latest status + timeline
```

- Statuses: `acknowledged` ("I have seen this"), `outside` ("I am outside / away"), `needs_assistance`.
- All are **self-reported**. The app collects no location. "Outside" does not prove where someone is.
  "Needs assistance" contacts nobody: it only tells other members of the same household.
- Repeating the same status is `unchanged` and is not stored twice. Removed members, resolved incidents
  and other households' incidents are rejected inside the database (`FORBIDDEN`, `INCIDENT_NOT_ACTIVE`),
  and the API audits the rejection.
- Administrators see counts per incident on `/app/manage` (seen, outside, needs assistance, minutes to
  the first acknowledgement, push outcomes). Members see names on the incident page, because coordination
  is the purpose. System administrators see neither (§9).

## 6. Practice isolation

```mermaid
flowchart TD
  subgraph Guided["Guided scenarios (/app/practice)"]
    F[fixtures in lib/domain/practice.ts] --> SS[SimulatedScreen: dashed border,<br/>'Simulated screen' label, inert call button]
    SS --> Q[question → explanatory feedback<br/>Next only after the best answer]
    Q --> C[Finish → POST /api/me/progress<br/>tutorial_progress 'practice.&lt;id&gt;']
  end
  subgraph Missions["Virtual-device missions (existing since Phase 1)"]
    V[virtual device only] --> SA[alert_events.is_simulation = true]
    SA --> IN[in-app record only: push 'skipped — practice']
  end
  G{genuine POSSIBLE_LEAK unresolved?} -->|yes| INT[practice paused:<br/>'A real alert is active…']
  DB[(SIMULATION_ISOLATION trigger)] -. simulation alerts require a virtual device .-> SA
```

- Guided scenarios read **no** household data and write only the person's completion row. They create no
  alert, command or notification (`phase5.spec` checks the database).
- Six scenarios:
  - device disconnected;
  - sensor warning;
  - urgent possible leak;
  - notifications unavailable;
  - shut-off failed;
  - family coordination.
- Each scenario has three steps (situation, decide, learn). There is no score, timer or ranking.
- A practice banner is always visible on the page: "Practice mode: nothing here is real…".

## 7. Offline application behaviour

```mermaid
flowchart TD
  N[navigation request] --> SW{service worker<br/>jk-shell-v4}
  SW -->|network OK| NET[page from server]
  SW -->|network fails| OFF[/offline from cache]
  OFF --> L{language}
  L -->|jk_locale cookie or saved choice| G[guide in English / ಕನ್ನಡ / हिन्दी<br/>leave first · leak steps · 1906/112/101/108]
  G --> NS[no device status shown]
  I[install event] --> PC[precache: /offline, icons, logo, manifest,<br/>its JS/CSS, and WOFF2 fonts for Latin,<br/>Devanagari, Kannada referenced from the CSS]
  A[activate] --> DEL[delete caches other than jk-shell-v4]
```

- `/offline` is a static page with all three languages' text embedded. The choice follows the app's
  language cookie and can be changed on the page.
- Only the WOFF2 files for the scripts the app uses are precached (18 files, about 0.56 MB), not every
  subset.
- Help shows offline readiness (`OfflineReadiness`). It checks whether `/offline` is in the current cache.
- No device or incident status is ever shown offline: none can be known.

## 8. PWA installation

```mermaid
flowchart LR
  B[browser] -->|beforeinstallprompt (Chromium)| CAP[captureInstallPrompt — Pwa.tsx]
  CAP --> IC[Profile → Install card: Install button]
  B -->|iOS Safari / no event| HINT[platform hint: Share → Add to Home Screen]
  ST[display-mode: standalone] --> DONE[“Installed” state]
```

Installing is optional. Alerts, Help and the offline guide also work in a browser tab.

## 9. Tenant-aware data access and administrator integration

```mermaid
flowchart TD
  U[signed-in person] --> CP[(control plane:<br/>profiles, memberships, preferences,<br/>notification_subscriptions, tutorial_progress)]
  U -->|householdTx: membership re-checked| HDB[(household data:<br/>alert_events, incident_responses,<br/>device_commands, notification_logs)]
  HDB -.->|shared mode| APPDB[(application DB + RLS)]
  HDB -.->|database mode| TDB[(jk_t_&lt;household&gt; via tenant router)]
  HA[household administrator] -->|householdReadiness, incidentCoordination<br/>(admin role checked explicitly)| HDB
  SA[system administrator] -->|platform_safety_readiness(): 5 counts,<br/>values 1–4 shown as 'fewer than 5'| CP
  SA -. no access .-> HDB
```

- `incident_responses` and the new `notification_logs` retry columns are **household data**. Shared mode
  stores them in the application database (migration 0016). Database mode stores them in each household
  database (`supabase/tenant/0002`, `TENANT_SCHEMA_VERSION = 2`). There is no dual write, and no silent
  fallback to shared storage after a tenant error: the phone shows "household database unavailable".
- Checklist and practice completion are person data in `tutorial_progress`, stored as `checklist.<key>`
  and `practice.<id>`. Resetting tutorials does not erase them.
- `incidentCoordination` checks the administrator role explicitly. This matters because `householdTx`'s
  `adminOnly` is enforced only in database mode.
- The system administrator's card (`/system/notifications`) reads one control-plane function:
  - It returns counts of people with push, active subscriptions, people who practised, practice
    completions, and people who started the checklist.
  - Counts from 1 to 4 are suppressed (`SMALL_COHORT = 5`).
  - It returns no household identity, person, endpoint or response.
