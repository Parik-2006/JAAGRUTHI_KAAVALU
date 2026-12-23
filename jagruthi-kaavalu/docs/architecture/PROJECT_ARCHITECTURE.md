# Project architecture

Jagruthi Kaavalu is one Next.js application (App Router, TypeScript strict) backed by one
PostgreSQL database. There are no microservices. The ESP32 talks to the same app over HTTPS.

```mermaid
flowchart LR
  subgraph Home["Household (local, independent of cloud)"]
    S[MQ-6 / MQ-2 / DHT22 / IR] --> D[ESP32 detection loop<br/>core 1]
    D --> L[LEDs, buzzer*, virtual valve]
    D -- queue --> N[network task<br/>core 0]
    B[Manual button] --> D
  end
  N -- HTTPS batch + events --> API
  subgraph Cloud["Next.js app (Vercel Hobby or local)"]
    API[Route handlers<br/>Zod + auth + rate limit] --> DB[(PostgreSQL<br/>RLS + SQL functions)]
    UI[Household / admin / engineer UI<br/>PWA] --> API
    SIM[Virtual ESP32 + 25 scenarios] --> DB
  end
  API -- Web Push (VAPID) --> Phone[Family phones]
  ML[ml/train.py<br/>local Python] -- results.json --> DB
```
`*` buzzer disabled in firmware until the hardware fault is fixed.

## Layers

| Layer | Location | Notes |
|---|---|---|
| Pure domain logic | `src/lib/domain/` | detection (mirrors firmware), home-status derivation, virtual device, features. Unit tested. |
| Scenarios | `src/simulation/scenarios.ts` | 25 seeded, deterministic scenarios |
| Database | `supabase/migrations/` | schema, RLS, SECURITY DEFINER business functions, triggers |
| Server services | `src/lib/server/` | DB access (`asUser` sets the JWT claims and `authenticated` role so RLS applies), auth, telemetry, commands, simulation, notifications |
| API | `src/app/api/**/route.ts` | thin handlers via `route()`: Zod validation, CSRF origin check, error mapping |
| UI | `src/app/`, `src/components/` | server components for data, client components for live parts |
| Firmware | `firmware/` | Arduino sketch + host parity test |
| AIML | `ml/` | local training, results imported into the DB |

## Key design decisions

The full log is in `ARCHITECTURE_DECISIONS.md`. The ones that shape everything else:

1. Local protection never depends on the cloud. Detection and the (simulated) valve run in the ESP32 safety loop; networking runs in a separate FreeRTOS task with short timeouts and a ring buffer.
2. Tenant isolation is enforced in PostgreSQL, not in the frontend. The server runs each user request as the `authenticated` role with `request.jwt.claims` set, so the same RLS policies apply locally and on Supabase.
3. State changes go through SQL functions that lock the rows they depend on (household row for member caps, device row for shut-off). Concurrency limits are therefore correct under parallel requests.
4. Simulation is isolated by data model: virtual devices, `simulation_readings`, and triggers that reject simulated commands/alerts on physical devices and real readings from virtual ones.
5. Serverless-friendly simulation: the browser drives ticks (`/api/simulation/:id/tick`); each tick is deterministic from `(seed, step)`. Abandoned runs stop after 5 minutes without a tick.
6. One poller per tab (`StatusProvider`) feeds Home, Alerts and the emergency overlay.
