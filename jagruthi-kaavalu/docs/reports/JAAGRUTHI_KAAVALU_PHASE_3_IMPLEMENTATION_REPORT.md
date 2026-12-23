# Jaagruthi Kaavalu: Phase 3 implementation report

**Household administrator dashboard: real-data analytics, device intelligence, insights and reporting**

Branch `feature/phase-3-household-analytics` (from Phase 2 commit `1fc9bfc`). Academic prototype:
not a certified gas safety device. Gas values are raw ADC counts, not concentrations, and valve
control is not hardware-validated.

> **Phase 3.1 closure (2026-12-01):** the mobile Reports overflow, the broken A4 PDF and the
> verification left open below were fixed and re-verified on the final code in
> [`JAAGRUTHI_KAAVALU_PHASE_3_1_STABILIZATION_REPORT.md`](JAAGRUTHI_KAAVALU_PHASE_3_1_STABILIZATION_REPORT.md).
> The test results in this report are kept as they were recorded; the Phase 3 screenshots and
> PDF in `screenshots/phase-3/` are historical and predate those fixes.

---

## 1. Executive summary

Phase 3 turns the household administrator's area into a dashboard built only on recorded data:

- **Pages:** Overview, Family, Device, Analytics, Activity and a new **Reports** section.
- **One shared period:** every section uses the same reporting period (24 h, 7 d, 30 d or custom
  IST days), set in the URL.
- **Analytics content:** gas, temperature and humidity charts that show gaps instead of inventing
  data; connection and monitoring coverage with a documented formula; incidents counted once;
  acknowledgement timing with sample sizes; notification outcomes that never claim delivery;
  command history with the valve caveat; deterministic "Things to check".
- **Outputs:** a printable A4 summary (explicitly not a certificate) and secure CSV exports.
- **Security model:** everything runs under row-level security as the signed-in administrator.
  The only new elevated code is one administrator-checked function that returns counts and
  booleans.

A benchmark on an isolated database (about 400k synthetic readings) found two serious performance
problems: per-row security checks and an expensive coverage query. Both were fixed with the same
access rules: 7-day analytics went from 20.7 s to 0.47 s, and 30-day analytics from 15.4 s to 1.7 s.
At the firmware's real rate (about 1M readings a month), 30-day views are still slow. The figures
are in section 29, and the hourly-rollup fix is proposed for Phase 4.

The final full end-to-end run also found a real authorization-ordering defect: management pages
relied on a layout redirect that runs concurrently with the page. It was fixed and is now guarded
by a static test (section 38). No new dependencies, paid services or external analytics were added.

## 2. Scope and constraints honoured

- No rebuild; Next.js 15 PWA architecture, cream and forest-green design system and original logo preserved.
- No existing documentation, firmware, ML code, migrations or reports deleted. Historical migrations were not edited; only two new forward migrations were added.
- `jk_dev` was not reset, migrated or written to. It was read once, read-only and counts only, for the upgrade guide.
- Tests used isolated databases: `jk_test`, `jk_e2e`, `jk_upgrade`, and the temporary `jk_analytics_bench`.
- No real gas hardware was operated; no automatic valve decisions were added; no new controls.
- No fabricated readings or results: all screenshot and benchmark data is synthetic and labelled.
- No push, merge or deploy. Phase 4 was not started.

## 3. Baseline audit (before changes)

| Item | Result |
|---|---|
| Branch / commit | `feature/phase-2-household-auth-security` at `1fc9bfc` |
| Full production e2e | 42 / 42 passed (6.3 min) |
| Unit + integration | 174 passed |
| Existing analytics | `queries.householdAnalytics()` with ranges hour/today/week |

Defects found in the existing analytics, all fixed in Phase 3:

1. Availability was computed as distinct minutes with a reading divided by minutes in the window.
   This over-counts sparse data, ignores pairing time and ignores sensor validity.
2. The warnings and acknowledgement figures included practice (`is_simulation`) and device
   test-mode alerts.
3. Practice runs auto-acknowledge for the session owner (`simulation.ts`), so their response times
   looked instant.
4. The Overview showed "Alerts delivered (7 days)" as `sent / total` push rows. That counted
   practice alerts and presented provider acceptance as delivery.
5. Charts used `monotone` smoothing, which can visually hide or invent peaks.
6. Three different staleness rules existed (Home, coverage, offline sweeper).

## 4. Branch and commit strategy

Ten logically separated commits on `feature/phase-3-household-analytics` (final hash in
section 36):

1. analytics domain (periods, coverage rule, zero-safe metrics, provenance, CSV);
2. analytics layer (repository, service, insights, migration 0007, tests);
3. APIs (analytics, activity, export);
4. dashboard UI;
5. screenshots;
6. performance (RLS rewrite, single-pass coverage, benchmark) and documentation;
7. query-design documentation;
8. bundle split;
9. page-guard fix;
10. loading and error states, report and final documentation.

## 5. Architecture overview

See [`HOUSEHOLD_ANALYTICS_ARCHITECTURE.md`](../architecture/HOUSEHOLD_ANALYTICS_ARCHITECTURE.md)
(with Mermaid flow and sequence diagrams).

```mermaid
flowchart LR
  UI["Pages /app/manage/*"] --> SV[analytics service]
  API["/api/household/{analytics,activity,export}"] --> SV
  SV --> REPO["repository (SQL only)"] -->|asUser · RLS| PG[(PostgreSQL)]
  SV --> DOM["domain: periods, coverage, ratios,<br/>provenance, insights, CSV"]
```

## 6. Analytics layer separation

| Layer | Files | Rule |
|---|---|---|
| Domain (pure, unit-tested) | `src/lib/domain/analytics.ts`, `csv.ts`, `insights.ts` | no I/O |
| Queries | `src/lib/server/analytics/repository.ts` | SQL only; household id passed in; period-bounded |
| Business rules and composition | `service.ts`, `exports.ts`, `page.ts` | provenance filtering, acknowledgement timing, reason normalisation |
| HTTP | `src/app/api/household/*` | authority first, then validation |
| UI | `src/components/analytics/*`, `ChartCard.tsx` | presentation only; every figure comes from the service |

The replaced code (`queries.householdAnalytics`, `AnalyticsClient.tsx`) was removed.
Their history remains in git.

## 7. Reporting period and time zones

Presets 24 h / 7 d (default) / 30 d / custom. Custom periods are whole IST days, end date included,
up to 31 days, validated (impossible dates, reversed ranges, future starts → 422 or an
explanatory page state). Storage is UTC; display is IST (`Asia/Kolkata`). Buckets are 15 min, 1 h
or 1 day, aligned to IST midnight. The period lives in the URL, so Overview, Analytics, Device and
Reports stay consistent, are bookmarkable and work with the back button. Definitions:
[`ANALYTICS_METRIC_DEFINITIONS.md`](../database/ANALYTICS_METRIC_DEFINITIONS.md) §1.

## 8. Physical versus practice (virtual) data

- Physical readings (`sensor_readings`) and practice readings (`simulation_readings`) are separate
  sources. A **Physical / Practice** switch appears only when both exist.
- Practice views carry a banner and "Practice data" badges, and have no availability figure.
- Alerts are classified as `real`, `test_mode` (physical device in software test mode) or
  `practice`. Only `real` alerts count in household figures; the other two are reported
  separately ("Not counted above: …").
- Practice commands are labelled "Simulated".
- Practice data cannot inflate real metrics. Integration test: "practice data is never mixed
  into physical analytics".

## 9. Overview dashboard

Contents:
- household identity with the rename and help controls on their own row on phones;
- seats;
- the Home safety status;
- shortcuts: active alerts, device state, report;
- **Last 7 days** summary;
- **Things to check**;
- recent security activity.

The misleading "Alerts delivered" figure was removed. The Overview loads no charting code
(176 kB first load, previously 328 kB).

## 10. Overview metrics and zero denominators

Monitoring available %, interruptions with the longest one, incidents (active and resolved), and
typical time to first acknowledgement with its sample size. `ratio()` and `percent()` return
`null` for a zero denominator, and the UI shows "Not available", "No acknowledgement data" or a
reason ("No physical device", "Not measured for practice data"). A percentage is never computed
over nothing.

## 11. Gas sensor charts

- Shows raw 12-bit ADC values for MQ-6 (LPG) and MQ-2, plotted as the **maximum valid value per
  bucket**, so peaks are not averaged away.
- Min, average and count are in the table view.
- Empty buckets are `null`, so the line breaks; it is never drawn as zero or joined across gaps.
- Readings flagged invalid are excluded.
- The device-configured thresholds are dashed reference lines, labelled "prototype reference
  values, not calibrated safety limits".
- The words "ppm", "concentration", "consumption" and "leak volume" are never used for values.
  The e2e test asserts that no "ppm" text appears.

## 12. Temperature and humidity charts

DHT22 bucket averages from valid readings only, with min and max in the table view. A note says
these values are context only and do not indicate gas.

## 13. Connection and monitoring coverage

Formula (metric definitions §4): each reading covers the time until the next reading, up to the
evidence window G (Home's staleness rule: 90 s by default). This is measured from
max(period start, pairing) to min(period end, now).

- **Connected:** any reading arrived.
- **Monitoring available:** both gas sensors were valid.

The dashboard shows interruptions (≥ 1 s, including leading and trailing gaps), the longest
interruptions with times, and daily availability per IST day. Incomplete data is handled honestly:
"No physical device", "Not measured for practice data", "Device was not paired yet". The
definition is printed under the list.

Tests with hand-computed values:
- 0/10/20/320 s readings → 47.5 % connected and 45 % monitored;
- pairing inside the window;
- no readings → 0 % with a correct denominator;
- a reading split across IST midnight.

The offline sweeper's longer alert rule (12 × sample interval) is documented as a separate, deliberate rule.

## 14. Heartbeat and communication health

The server has no heartbeat history, only `last_seen_at`. Communication health is therefore
derived from readings. `sampled_at` is reconstructed from device uptime, so latency is not
measurable. RSSI, latency and battery are **not shown**, and the page says so. The Device page
shows:
- last communication;
- pairing date;
- expected upload interval (10 s);
- "counted offline after" (90 s);
- firmware version;
- current sensor validity.

## 15. Alert analytics

One `alert_events` row is one incident; the database allows one active alert per device and type,
so there is no double counting. The page shows incidents per IST day stacked by severity, counts by
severity and type, active and resolved counts, and typical duration with n. With zero incidents it
shows "No incidents recorded in this period", with the note that this is **not proof there was
no risk**, especially during interruptions.

## 16. Acknowledgement timing

Time to first acknowledgement = earliest acknowledgement by anyone in the household minus the
alert start, for real incidents only. The page shows the median, mean, slowest, "a of n" and the
number never acknowledged. With no acknowledged incidents it shows "No acknowledgement data". It is
not measured for practice runs, because those auto-acknowledge.

## 17. Notification analytics

Push outcomes for real incidents:
- "Accepted by push service": explicitly not receipt or reading;
- failed;
- not sent, with normalised reasons: not configured / no device registered / turned off /
  practice / provider error.

The page states whether push is configured on this server (`pushReady()`). Per-member readiness
comes from the new administrator-only function and shows counts and booleans only; endpoints and
keys are never selected. There are no retries in the system, so no retry figures are shown.

## 18. Command history

The most recent commands in the period (10 on the Device page, 15 in the report; the API returns
up to 50), with:
- status;
- physical or simulated, clearly labelled;
- requested time;
- requester ("former member or automatic" when the profile is not visible);
- linked alert type;
- the device's last report and the failure reason.

When `valve_hardware_validated` is false, a warning states that a device report of execution
does not prove that the valve moved. No new controls were added.

## 19. Deterministic insights

`householdInsights()` applies 15 rules with fixed thresholds; they are documented in the metric
definitions §11 and covered by 7 unit tests. Each insight has a title, the evidence, and a link to
the next step. There is no AI, no safety score and no prediction. With no findings, the text is
"Nothing needs your attention in this period, **based on the data received**".

## 20. Device dashboard

Contents:
- existing management, unchanged (rename, pairing, virtual device, research consent);
- the period bar;
- device health (section 14);
- latest valid gas and environment readings with times;
- command history (section 18);
- troubleshooting text chosen from the device state: OK, never reported, offline, sensor fault,
  or virtual.

## 21. Family refinements

| Issue | Change |
|---|---|
| Narrow household name on phones | Rename and help controls moved to their own row below 640 px; names wrap anywhere |
| Truncated long emails | Full address available as a tooltip (`title`) |
| Cramped reserved-seat label ("Held by an invitation") | Shortened to "Invited" (all 3 languages); the full sentence remains below the meter; labels centred with tight leading |
| Tabs hidden off-screen (no scroll affordance) | Tabs wrap onto a second row instead of scrolling, so no section is hidden; the tour text was updated |
| Seat wording / repeated explanations | Shorter seat label and a single explanation under the meter |
| Readiness indicator | Notification readiness per member on Analytics and Reports (section 17) |

## 22. Activity timeline

Contents:
- filters: All, Family, Device, Household settings, Security (refused attempts and sensitive
  changes), each with a one-line explanation;
- events grouped by IST day;
- actor labelled as a person, "Former member", the device or "Automatic";
- refused attempts badged;
- keyset pagination ("Show older activity", `(created_at, id)` cursor), with an error message if
  loading fails.

Account events (`auth.*`) are never shown. Exports are audited as "Data downloaded".

## 23. Printable report

`/app/manage/reports`: a household monitoring summary for the selected period. It contains:
- logo, household, period, generated time and source;
- the disclaimer, which says it is **not a certificate**;
- summary and insights;
- device information;
- all charts at a fixed width for print;
- coverage, incidents, acknowledgement times, notifications and commands;
- a Limitations list.

Print uses the browser (A4, 14 mm margins, app chrome hidden). No PDF library or service is used.
Details: [`HOUSEHOLD_REPORTING.md`](../architecture/HOUSEHOLD_REPORTING.md).

## 24. CSV exports

Six datasets: readings, alerts, availability, notifications, commands, activity.

- **Authorization:** checked on the server per request; household-scoped via RLS.
- **Period:** validated, at most 31 days.
- **Size:** at most 50,000 rows (413 otherwise).
- **Formula injection:** cells starting with `= + - @`, tab or CR are prefixed with `'`.
- **Headers:** `private, no-store`, attachment, `nosniff`.
- **Abuse limits:** rate-limited to 30 per hour; each export is audited with its row count only.
- **Format:** UTF-8 BOM and CRLF line endings. Column names state units (`mq6_raw_adc_0_4095`),
  and provenance is a column.

## 25. Analytics APIs

| Endpoint | Notes |
|---|---|
| `GET /api/household/analytics?range&from&to&source` | Replaces the old hour/today/week contract; administrator first, then validation; 120 per minute |
| `GET /api/household/activity?filter&cursor` | Cursor format and filter validated (422) |
| `GET /api/household/export/{dataset}?range&from&to` | Unknown dataset → 404 |

All are wrapped in `route()` (CSRF origin check, `no-store`).

## 26. Authorization and isolation

See [`HOUSEHOLD_ANALYTICS_AUTHORIZATION.md`](../security/HOUSEHOLD_ANALYTICS_AUTHORIZATION.md).

- Household id always comes from the server-side membership.
- Queries run as `authenticated`, so RLS applies.
- No new elevated reads; the only `asService()` use is writing the export audit row.
- Members get 403 before validation.
- Other households see nothing.
- Device serials are redacted.
- All six management pages now guard themselves (section 38).

## 27. Database changes

| Migration | Contents |
|---|---|
| `20261130000007_phase3_household_analytics.sql` | `household_notification_readiness(uuid)`: SECURITY DEFINER, raises FORBIDDEN unless the caller is administrator of that household, revoked from `anon` |
| `20261130000008_phase3_rls_performance.sql` | `current_admin_household_id()`; eight read policies re-created with identical meaning in once-per-query form; index `simulation_readings (device_id, sampled_at)` |

There are no new tables and no changes to existing rows. The upgrade is tested on `jk_upgrade`
for Phase 1.1 → latest and Phase 2 → latest with data in place.

## 28. Indexes

One index was added, justified by `EXPLAIN ANALYZE`: the latest practice reading went from 17.8 ms
to 6.3 ms. Three candidate indexes were rejected with evidence. See
[`ANALYTICS_QUERY_DESIGN.md`](../database/ANALYTICS_QUERY_DESIGN.md) "Index decisions".

## 29. Performance and benchmark

Setup: `scripts/bench-analytics.ts`, isolated `jk_analytics_bench`, role `authenticated`,
402,632 synthetic readings. Hardware: Intel i5-1345U, 15.6 GiB RAM, PostgreSQL 16.16.

| Median (ms) | Initial | After RLS rewrite | Final |
|---|---:|---:|---:|
| 24 h | 3,056 | 261 | **72** |
| 7 d | 20,681 | 2,235 | **472** |
| 30 d | — | 15,425 | **1,714** |
| activity page | — | 2.4 | 4.4 |
| CSV 24 h readings | — | — | 93 |

Firmware rate (one reading every 2.5 s, ~1.0M readings in 30 days), measured with an intermediate
version: 24 h 427 ms, 7 d 2,741 ms, 30 d 14,651 ms. The re-run with the final code was stopped by
Claude Code because the machine was low on memory, and the project owner chose not to repeat it.
The estimate (≈ 4× the 10 s figures) is **not verified**.

## 30. Chart design

`ChartCard` changes:
- `linear` lines (no smoothing);
- theme colours (forest green, muted gold, info blue, red, neutral, sage) plus dash styles, so
  colour is never the only cue;
- data-source badge;
- screen-reader summary;
- table alternative with extra columns;
- empty state;
- tooltip clamped inside the viewport;
- fixed size for print.

There are no gradients, neon colours or 3D effects. Recharts was already installed; no other chart
library was added.

## 31. Tutorials

driver.js tours (they can be replayed, and close at once on an emergency):
- `manage`: 4 steps;
- `analytics`: 9;
- `device`: 6;
- `activity`: 3, new;
- `reports`: 5, new;
- `family`: existing.

All are in English, Kannada and Hindi.

## 32. Internationalisation

301 new strings per language were added (counted in English: tour steps and the `an.*` and `insight.*`
namespaces, plus `manage.reports` and `activity.household_export`), 7 were changed (tour texts and the
seat label), and none were removed. The parity test (identical keys and placeholders
in en, kn and hi) passes. Dates and numbers are formatted per locale in IST.

## 33. Accessibility

- axe (WCAG 2.2 A/AA) reports no violations on all five dashboard pages in all three languages
  at phone width.
- Each chart has a text summary and a table alternative.
- Pressed and current states are exposed for toggles and filters.
- Errors use `role="alert"`; loading uses `aria-busy` and a status message.
- Touch targets are at least 44 px; reduced motion is respected.

## 34. Responsive design

No horizontal overflow on Analytics, Reports or Device at 12 sizes from 320 × 568 to 1920 × 1080,
plus 844 × 390 landscape (e2e), and on all five pages at 390 and 1440 wide in three languages.

## 35. Loading, empty, error and offline states

| State | Implementation |
|---|---|
| Loading | `app/app/manage/loading.tsx` (placeholder blocks, `aria-busy`, no numbers); spinner on the period bar while a new period renders; "Show older activity" spinner |
| Empty | Per section: "No readings in this period", "No incidents recorded…", "No acknowledgement data", "No push notifications were attempted…", "No shut-off commands…", "No interruptions", no device |
| Error | `app/app/manage/error.tsx` (honest message and retry, details only in the console); invalid period page state; activity load failure message |
| Offline | Existing service worker serves `/offline` for failed navigations; CSV downloads and activity paging fail with a message, never with stale figures |

## 36. Testing: commands and actual outcomes

All runs below used isolated databases. "Final code" means commit `9ce0bdc` or later.

| Command | Code state | Outcome |
|---|---|---|
| `npm run lint` | final | 0 problems |
| `npm run typecheck` | final | 0 errors |
| `npm test` (unit + PostgreSQL integration on `jk_test` / `jk_upgrade`) | after the performance work | **216 / 216 passed** (15 files) |
| `npx vitest run tests/unit` | final (incl. page-guard tests, loading/error strings) | **166 / 166 passed** |
| `npm run build` | after the page-guard fix (before `loading.tsx` / `error.tsx`) | success; `/app/manage` 176 kB first load |
| `npm run test:e2e` (production, `jk_e2e`) | after the UI, performance and bundle work, before the page-guard fix | **47 / 47 passed** (7.9 min): 42 Phase 1–2 tests + 5 Phase 3 tests. The server log showed the `FORBIDDEN` that led to fix #8 (section 38) |
| `npm run test:e2e` re-run | page-guard fix | **stopped by Claude Code because the machine was low on memory** after 36 of 47 tests. All 36 passed, and the `FORBIDDEN` log line no longer appeared (the member test that produced it is test 25). Tests 37–47 (Phase 2 UI, Phase 3 spec) were **not re-run** on the final code |
| `tests/e2e/phase3-analytics.spec.ts` with `SHOTS=1` | before the later UI fixes (sub-second gaps, tabs, seat label, page guard, loading and error states) | **5 / 5 passed**; screenshots in `phase-3/` **predate those fixes** |
| `npm run test:e2e:dev` (cold `next dev`) | — | **not run in Phase 3** |
| `npm run test:fw` | final | detection parity: all checks passed |
| `npm run test:py` | final | 6 / 6 passed |
| `python scripts/contrast.py` | final | 33 pass, 0 fail |
| `npm audit` (all / production) | final | 0 vulnerabilities |
| Benchmark, 10 s readings (402,632 rows) | final | section 29 |
| Benchmark, 2.5 s readings (~1.16 M rows) | intermediate | section 29; the final-code run was stopped by Claude Code (low memory) |

New tests in Phase 3:
- 16 analytics-domain unit tests and 7 insight unit tests;
- 10 analytics integration tests with hand-computed values;
- 1 upgrade test (Phase 2 → 3);
- 13 page-guard tests (part of `route-guards.test.ts`);
- 5 Playwright tests in the Phase 3 spec, covering API security, CSV, three languages with axe,
  content and print, and 13 viewports.

## 37. Screenshots

`docs/reports/screenshots/phase-3/`: Overview, Analytics, Device, Activity and Reports. Each is in
English at desktop and phone widths, and in Kannada and Hindi at phone width; there is also
`report-print-a4.pdf`, printed through Chromium. All show the synthetic fixture household
"Analytics fixture household" (device "Synthetic fixture sensor"). No real household data is used.

## 38. Defects found and fixed during Phase 3

| # | Found by | Defect | Fix |
|---|---|---|---|
| 1 | audit | Availability by distinct minutes; practice mixed into warnings and acknowledgements; "delivered" wording | New service (sections 8, 13, 16, 17) |
| 2 | integration test | A household with no devices defaulted to practice mode | Default to physical unless only a virtual device exists |
| 3 | screenshot review | A 0 s "interruption" (pairing and first reading in the same second) | Gaps shorter than 1 s ignored |
| 4 | screenshot review | Cramped household header and seat label on phones; hidden tabs | Section 21 |
| 5 | benchmark | Per-row SECURITY DEFINER calls in RLS policies | Migration 0008 |
| 6 | benchmark and `EXPLAIN` | Coverage day × segment join; `numeric` arithmetic; disk sort | Single-pass `float8` query, per-transaction `work_mem` |
| 7 | build output | Overview loaded the chart library | Chart-free `Summary.tsx` |
| 8 | full e2e server log | Management pages ran their queries for members, because layout and page render concurrently; the database refused (`FORBIDDEN`) and no data was exposed | `requireHouseholdAdminPage()` on all six pages, plus a static test for `/app/manage` and `/system` pages |
| 9 | e2e fixture | Two `now()` calls 12 ms apart made an exact timing assertion flaky | One fixed timestamp in the fixture |

## 39. Dependencies and cost

No dependencies were added, removed or upgraded (`package.json` and the lockfile are unchanged).
No paid APIs, UI libraries or services were added. Local analytics need no external service.
Printing uses the browser.

## 40. Existing functionality preserved, `jk_dev`, and how to upgrade

- The Phase 1 and Phase 2 suites all pass (section 36), including household isolation,
  authentication hardening, flows, accessibility and responsiveness.
- `jk_dev` was **preserved**: no reset, no migration, no writes. One read-only check on
  2026-11-30 found 5 migrations, 2 households, 4 memberships, 3 devices, 0 readings and 0 alerts.
- Phase 2's migration 0006 is still pending on `jk_dev`, so the next migration applies 0006,
  0007 and 0008 in order.

Upgrade (PowerShell), from [`PHASE3_DEV_DATABASE_UPGRADE.md`](../setup/PHASE3_DEV_DATABASE_UPGRADE.md):

```powershell
# 1. stop the running dev server (Ctrl+C in its terminal)
npm run db:migrate     # applies only pending migrations (0006, 0007, 0008), each in a transaction
npm run dev
# 4. sign in again once (Phase 2 server-side sessions)
```

Never run `npm run db:reset` against `jk_dev`.

## 41. Known limitations and unverified items

- 30-day analytics at the firmware's real data rate are slow (seconds). The final code was not
  re-benchmarked at that rate (section 29).
- Isolation is shared-schema RLS, not physically separate databases per household. `asService()`
  uses the server's own superuser connection (unchanged from Phase 2; used in Phase 3 only for the
  export audit row).
- Push, email, Supabase and OAuth were never verified against live services. Push is not
  configured locally, so the "accepted by push service" figures were only tested with synthetic
  log rows.
- No heartbeat history: communication health is inferred from readings. RSSI, latency and battery
  are not available.
- Raw readings are kept 30 days, so older custom periods may be incomplete. Reports state this.
- The printed PDF was produced by Chromium in the e2e run and checked by structure (print media
  hides the app chrome, and the limitations heading is present). It was not checked visually on
  paper.
- Rate limits are fixed windows per administrator; they do not limit concurrent heavy queries.
- Insights cover only the period's incidents. An incident that started before the period and is
  still active appears on Home and Alerts, not in "Things to check".
- Carried over from Phase 2: a known email can be kept blocked through the per-email login window
  unless `TRUST_PROXY=1` is set; there is no multi-factor authentication.

## 42. Remaining risks

- **Long-period performance at real data rates.** An administrator opening a 30-day view on
  slow hardware waits several seconds. Mitigation is in Phase 4 (hourly rollups).
- **Misreading of figures.** Every figure carries its definition, but "monitoring available"
  could still be mistaken for "safe". The UI and report repeat that it is not.
- **RLS policy rewrite.** It relies on the invariant "one household per account"
  (`household_members.user_id UNIQUE`). If that invariant is ever relaxed, the policies must be
  revisited. This is noted in migration 0008.

## 43. Phase 4 scope (recommended, not started)

1. Hourly per-device rollups maintained at ingestion (late uploads re-aggregated), so long-period
   analytics read about 720 rows instead of about 1M.
2. Heartbeat records from the device (uptime, RSSI, Wi-Fi reconnects), so communication health
   can be measured directly.
3. Notification delivery receipts (service-worker acknowledgement) and retry policy, with honest
   delivered and seen metrics.
4. Valve hardware validation, so command reports can be trusted as physical evidence.
5. Calibration workflow (if ever in scope) before any concentration claims.
6. Scheduled retention job and archive export.
7. Live verification on Supabase and real push and email providers; optional multi-factor
   authentication.
