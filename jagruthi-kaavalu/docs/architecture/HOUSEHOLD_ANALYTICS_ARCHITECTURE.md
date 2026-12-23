# Household analytics architecture (Phase 3)

The household administrator dashboard (Overview, Family, Device, Analytics, Activity,
Reports) is built on one household-scoped analytics layer. Phase 3 added no new runtime
dependencies, no paid services and no external analytics: everything runs on the existing
Next.js + PostgreSQL stack, with Recharts (already installed) for charts.

## Layers

```mermaid
flowchart TB
  subgraph Browser
    P[Server-rendered pages<br/>/app/manage/*] --> C[Client sections<br/>ChartCard, PeriodBar,<br/>ActivityTimeline]
  end
  subgraph Server["Next.js server"]
    PG[page.ts<br/>URL → period] --> S
    API["/api/household/analytics<br/>/activity · /export/[dataset]"] --> S
    S[service.ts<br/>compose one typed payload] --> R[repository.ts<br/>all SQL]
    S --> D[domain/analytics.ts<br/>periods, coverage rule,<br/>zero-safe ratios, provenance]
    S --> I[domain/insights.ts<br/>deterministic rules]
    X[exports.ts] --> R
    X --> CSV[domain/csv.ts<br/>formula-safe CSV]
  end
  subgraph DB["PostgreSQL (RLS on)"]
    R -->|asUser: role authenticated| T[(sensor_readings · simulation_readings<br/>alert_events · alert_acknowledgements<br/>notification_logs · device_commands<br/>audit_logs)]
    R --> F["household_notification_readiness()<br/>(SECURITY DEFINER, admin only)"]
  end
  P --> PG
```

| Concern | Location |
|---|---|
| Period parsing, buckets, IST, zero-safe ratios, coverage reference, provenance | `src/lib/domain/analytics.ts` |
| CSV encoding and formula-injection protection | `src/lib/domain/csv.ts` |
| Insight rules | `src/lib/domain/insights.ts` |
| SQL (queries only, period-bounded, aggregated in PostgreSQL) | `src/lib/server/analytics/repository.ts` |
| Composition, business rules (provenance filtering, ack timing, notification reasons) | `src/lib/server/analytics/service.ts` |
| CSV datasets | `src/lib/server/analytics/exports.ts` |
| Page helper (search params → period), insight inputs | `src/lib/server/analytics/page.ts` |
| HTTP | `src/app/api/household/{analytics,activity,export/[dataset]}/route.ts` |
| UI sections and charts | `src/components/analytics/*`, `src/components/charts/ChartCard.tsx` |
| Pages | `src/app/app/manage/{page,analytics,device,activity,reports}` |

## Request flow (Analytics page)

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Next.js page (server)
  participant S as analytics service
  participant P as PostgreSQL
  B->>N: GET /app/manage/analytics?range=7d
  N->>N: requirePageUser + manage layout (administrator only)
  N->>N: parseRange (422-style error state if invalid)
  N->>S: householdAnalytics(user, period, source?)
  S->>P: BEGIN; set role authenticated; claims.sub = user
  S->>P: devices, bucket series, summary, alerts, notifications,<br/>readiness, commands (parallel), coverage + daily coverage
  P-->>S: small aggregated rows (RLS-filtered)
  S-->>N: one typed payload (ISO strings, no secrets)
  N-->>B: HTML with server-rendered sections and charts
```

Changing the period is a link (`?range=…`), so every section re-renders consistently on the
server, the URL can be bookmarked, and the back button works.

## Design decisions

1. **Restricted access only.** All analytics SQL runs through `asUser()` (role
   `authenticated`, RLS on), with the household id from the server-side membership. No new
   `asService()` reads were added. The one capability RLS cannot express safely (push
   readiness, which needs `notification_subscriptions`, a table without a client policy) is a
   narrow SECURITY DEFINER function that checks administrator status and returns only counts
   and booleans. The only `asService()` write is the audit row for an export.
2. **Aggregate in the database.** Buckets, coverage (`lead()` window), daily coverage and
   incident statistics are computed in SQL; payloads are a few hundred rows regardless of
   reading volume. Bucket series are built with `generate_series`, so empty periods are
   explicit `null`s (gaps), never zeros.
3. **One coverage rule.** Coverage reuses the Home screen's staleness rule
   (`evidenceWindowMs`), so "online" on Home and "connected" in analytics agree.
4. **Provenance first.** Real, device-test-mode and practice data are separated in the service,
   not in the UI, so no page can accidentally mix them.
5. **Per-household database readiness.** Repository functions take a transaction handle,
   so a future per-household database adapter could supply a different connection without
   changing callers. Phase 3 does **not** implement physical per-household databases;
   isolation is shared-schema PostgreSQL RLS (see `docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`).
6. **Replaced code.** The Phase 1/2 `householdAnalytics()` in `queries.ts` and
   `AnalyticsClient.tsx` were removed. They computed availability as distinct minutes with a
   reading over minutes in the window, and mixed practice and real alerts in warning and
   acknowledgement figures.

## Performance

See `docs/database/ANALYTICS_QUERY_DESIGN.md`: the benchmark (≥ 400k synthetic readings,
isolated `jk_analytics_bench` database) found per-row SECURITY DEFINER calls in RLS policies,
which were fixed by migration `20261130000008_phase3_rls_performance.sql`.
