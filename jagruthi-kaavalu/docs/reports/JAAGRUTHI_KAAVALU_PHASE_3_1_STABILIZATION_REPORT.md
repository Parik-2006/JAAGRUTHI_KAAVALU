# Jaagruthi Kaavalu: Phase 3.1 stabilization report

**Analytics stabilization, mobile responsiveness, professional A4 reports and final regression verification**

Branch `feature/phase-3-household-analytics`, continuing from the Phase 3 commit `ed09fc8`. This
is an academic prototype, not a certified gas safety device. Phase 4 has not been started.

---

## 1. Initial defects

These were reported from the Phase 3 screenshots and the 11-page PDF:

1. Horizontal overflow on the mobile Reports page in all three languages: charts extended past
   their cards and the viewport.
2. The A4 PDF was compressed into a narrow left column, with text wrapping word by word,
   overlapping charts and tiles, large blank areas, poorly split cards and 11 pages.
3. Very long Analytics and Reports pages with no navigation.
4. Charts hard to read:
   - gas threshold labels;
   - congested alternating temperature values;
   - wide incident bars with fractional counts;
   - availability without a measured period.
5. Remaining household-management layout issues (names, controls, tabs, seat labels, long
   emails; a tooltip is not usable on touch screens).
6. A CSV formula-injection probe (`=HYPERLINK("http://x")`) shown as an actor name in
   documentation screenshots.
7. Two full e2e runs stopped for low memory, so the final code was not fully verified.
8. Device health showed sensor states as "OK" while the device was offline.

## 2. Reproduction on the latest Phase 3 code

Measurements came from a browser (Playwright, production build at `ed09fc8`), not from
screenshots. The probe spec was deleted after use; its results are below and in commit
`1724844`.

| Case | Measured |
|---|---|
| Reports, 390 px screen | document `scrollWidth` **714** > 390; gas, daily-availability and incident SVGs **680 px inside 358 px cards**; legends 668 px outside their cards |
| Analytics, 390 px | `scrollWidth` 390, no chart outside its card (responsive charts) |
| Reports and Analytics, 1280 px | no overflow |
| Print media, Reports (1280 px window) | shell `display: grid`, columns `240px 840px`, `<aside>` `display: none`, **`<main>` 240 px wide** |

Outstanding at the start of Phase 3.1: all items in section 1. Already fixed in late Phase 3 and
confirmed: the 0 s interruption (a ≥ 1 s rule, kept and covered by tests), the household header on
phones, and the "Invited" seat label.

## 3. Root cause of the mobile chart overflow

The Reports page passed the print chart width (`fixedWidth={680}`) to its charts on screen as well,
so each SVG was 680 px wide in a 358 px card. Phase 3's 13-viewport test did cover the Reports page, but it compared `scrollWidth` with
`window.innerWidth`. On the emulated mobile device (`isMobile`), an overflowing page widens the
layout viewport, and `innerWidth` follows it. That is the likely reason the overflow went
unnoticed; this mechanism was not verified separately. The Phase 3.1 measurement compares
against `clientWidth` and checks every chart against its own card, and it reproduces the defect
on the Phase 3 code (section 2).

## 4. Root cause of the broken A4 report

Print CSS hid the navigation (`aside { display: none }`), but the app shell stayed a CSS grid with
the columns `13.5rem / 15rem` and `1fr`. With the first grid item gone, `<main>` was auto-placed
into the **first** column, the 240 px navigation column. Everything was then laid out in 240 px:
text wrapped word by word, charts at their fixed 680 px overflowed it, and the page count grew
to 11.

## 5. Screen and print architecture

```mermaid
flowchart LR
  A["/app/manage/reports<br/>(screen, responsive)"] -->|"Print or save as PDF"| B["/print/household-report<br/>(A4 document)"]
  A --> S["householdAnalytics()<br/>one call = one snapshot"]
  B --> S
  A --> M["chartModels.ts<br/>(shared chart definitions)"]
  B --> M
  M --> C1["ChartCard variant=screen<br/>ResponsiveContainer, tooltip, table"]
  M --> C2["ChartCard variant=print<br/>fixed 680/332 px, no controls"]
```

- **App shell:** `print:block`, so any household page prints at full width.
- **Print document:** a separate route outside the app shell, `/print/household-report`, with
  its own layout:
  - administrator guard in both layout and page;
  - live emergency overlay on screen only;
  - preview toolbar on screen only;
  - `FitToWidth` scales the A4 sheet on narrow screens (CSS `zoom`), and print forces `zoom: 1`.
- **Screen Reports page:** never applies print sizes. Ctrl+P on it prints a one-line pointer to
  the A4 layout.
- **No duplicated calculations:** both pages call the same service and the same chart models.
- **A cascade defect found by the new tests:** the unlayered `.print-toolbar { display: flex }`
  beat Tailwind v4's layered `print:hidden`, so the print button appeared in print. Fixed with
  an explicit print rule.

## 6. Chart improvements

| Chart | Change | Preserved |
|---|---|---|
| All | `screen` and `print` variants; Y ticks number-formatted; X ticks fewer on narrow widths (`minTickGap`, `preserveStartEnd`); IST tick labels; theme colours plus dash styles for grayscale | table alternatives, tooltips (screen), practice badges, no animation |
| Gas | short threshold labels at opposite corners ("MQ-6 threshold" bottom-right, "MQ-2 threshold" top-right) | raw ADC, per-bucket maximum (peaks), `null` gaps |
| Temperature | investigated: the alternating pattern came from the **synthetic fixture** (a 25-minute sawtooth, `26 + (g % 50)/10`, averaged into 1-hour buckets, which aliases into an oscillation), not from aggregation or rendering. The fixture now uses a daily cycle with slight noise | real variation is not smoothed; lines stay point-to-point |
| Humidity | same tick and label improvements | valid DHT22 readings only |
| Availability | measured span stated; partial days (pairing day, today) drawn lighter, with a note; table column "Measured hours" | the calculation (unchanged), 0–100 % axis |
| Incidents | bars capped at 44 px; integer Y ticks; explicit zero-incident days across the period; the "not proof of no risk" text stays | one incident = one alert row |

**Data bug found by visual PDF inspection:** empty buckets were dated at the Unix epoch, so ticks
read "Jan 1, 05:30 AM". The cause was the Phase 3 series query `select g.bucket, s.*`: `s.*` also
contains `bucket`, which is NULL for empty buckets, and it overwrote the series column. Fixed with
an alias; the integration tests now assert every bucket's start time.

**Navigation:**
- an "On this page" section bar on Analytics and Reports (Summary, Gas sensors, Temperature and
  humidity, Device connection, Alerts and response, Notifications, Commands, Reports and exports);
- Commands added to Analytics;
- Overview tiles link to the matching Analytics sections;
- the coverage formula moved into an expandable "How this is calculated" (the safety
  limitations stay visible).

## 7. Responsive validation

`tests/e2e/phase3-1-layout.spec.ts` measures, in the browser:
- document width against `clientWidth`;
- every chart SVG and legend against its card;
- every card against the viewport;
- text that spills past its own box.

Coverage:
- all six management sections, at 390 and 1280 px, in three languages;
- Reports, Analytics, Device and Family at 13 sizes (320 × 568 to 1920 × 1080, plus 844 × 390
  landscape);
- larger-text mode at 320, 390, 844 × 390 and 1280.

Defects found and fixed:
- **Larger text at 320 px:** long words in the summary tiles overflowed their cards (now
  `overflow-wrap: anywhere` with `min-w-0`).
- **The period selector and activity filter did not wrap** (now `flex-wrap`).
- **Bottom-bar icon pills had a fixed 3.5rem width** (now "full cell width, at most 3.5rem").

Also fixed:
- **Long names and emails** wrap instead of being truncated with a tooltip. A test checks the
  full address is shown at 320 px.
- **Management tabs** wrap instead of scrolling.

**Fixed bottom bar:** in full-page screenshots it appears mid-page. That is a capture artefact
(a fixed element captured once). The real behaviour is tested: after scrolling to the end, the
last element sits above the bar.

## 8. Multilingual validation

English, Kannada and Hindi pass the layout and axe checks on all six sections (phone and desktop).
All new Phase 3.1 strings (sections, print, demo, monitoring-now, navigation, tour) exist in all three
languages, and the parity unit test passes. The PDFs render Kannada and Hindi in Noto Sans
Kannada and Noto Sans Devanagari, with conjuncts and vowel signs intact (inspected).

## 9. Final PDF page counts

| File | Pages | Size |
|---|---:|---|
| `docs/reports/screenshots/phase-3-1/report-print-a4-en.pdf` | 3 | A4 (209.9 × 297.0 mm) |
| `…/report-print-a4-kn.pdf` | 3 | A4 |
| `…/report-print-a4-hi.pdf` | 3 | A4 |

The brief's target was about 4–6 pages "if practical". The demonstration data fills 3 pages
without shrinking text below 10.5 px or omitting anything, so pagination was left natural. The
Phase 3 PDF had 11 pages.

## 10. Visual PDF verification

Every page of all three PDFs was rendered to an image (pypdfium2, a scratch tool outside the
project) and inspected:

- **Full width:** content uses the whole A4 content area.
- **Charts:** no chart, tile or table outside its area; no overlapping labels.
- **Two-column pairs:** temperature and humidity sit side by side without overlap.
- **Page breaks:** cards are not split.
- **Header:** logo, household, period, generated time, data classification, time zone.
- **Disclaimers:** the "not a certificate" disclaimer and the demonstration notice are present.
- **Limitations:** the limitations and footer are on the last page.

Two issues were found and fixed during inspection: the epoch tick labels (section 6) and uneven
body text size. In the final PDFs the device shows "Offline" when generated. That is correct: the
fixture's last reading was a few minutes old, and both "Status when generated" and "Things to
check" say so.

The e2e test independently checks print layout at the 688 px A4 content width, that no controls
are visible, zoom 1, and an equal page count from phone-sized and desktop-sized windows.

## 11. Security fixture improvements

- `tests/e2e/analytics-fixtures.ts` creates two kinds of fixture household:
  - **security fixtures** (`phase3-analytics.spec.ts`): adversarial names (`=HYPERLINK("http://x")`,
    `<img src=x onerror="window.__xss=1">Mallory`), never used for screenshots;
  - **demonstration fixtures** (`phase3-1-layout.spec.ts`, `phase3-1-screenshots.spec.ts`):
    fictional people (Kavya and Arjun Sharma, Priya Venkataramanan, Meera Iyer, Neha Kulkarni,
    Suresh Patil), with households flagged `is_demonstration`.
- New test: the HTML/script name renders as literal text in the activity timeline, family list
  and readiness list. No `<img>` element is created, `window.__xss` stays undefined, and the CSV
  export contains the name as quoted text.
- CSV escaping now also neutralises formula triggers after leading whitespace (including NBSP and
  ideographic space), a leading line feed, and the full-width forms ＝ ＋ － ＠. Unit-tested,
  together with negative cases ("a=b", Kannada text with a hyphen, " plain"). All Phase 3
  formula-injection tests are kept.
- **Persistent demonstration label:** migration `20261201000009_phase3_1_demonstration_flag.sql`
  adds `households.is_demonstration` (default false; not settable through the app, because
  `authenticated` has SELECT only). Demonstration households show a banner on every household
  page, and the A4 report states "Synthetic demonstration data (not real monitoring)".
- No historical audit records were altered.

## 12. Device status consistency

- **Device page:**
  - **Monitoring right now:** Yes only when the device is online **and** both gas sensors
    report valid. Otherwise "No: the device is offline …", "No: a gas sensor reports a fault" or
    "No: never reported".
  - **Sensor states:** when offline, labelled "Last reported sensor condition, as of
    <last contact>".
  - **Stale readings:** latest valid readings older than the offline limit are marked "older
    than the offline limit".
- **Active alerts now:** the analytics payload adds `household.activeNow` (real incidents active
  now, any start time). Analytics and Reports show "Active alerts right now: N" whatever the
  period, the insight rule uses it, and the emergency overlay remains on all household pages
  and the print preview.
- **One snapshot:** each report or page is built from a single service call. The e2e test checks
  that the screen report and the A4 document show identical monitored %, interruptions,
  incidents and acknowledgement time for a past custom period.
- **Definitions:** Overview, Device, Analytics and Reports all use `householdAnalytics()` and the
  same staleness rule as Home. Time windows are half-open IST periods, and coverage starts at
  pairing. Interruptions shorter than 1 s are ignored, confirmed by the existing integration test.

## 13. Memory-efficient test strategy

- **Playwright:** already one worker with no parallelism. Contexts created in tests are closed;
  the PDF test closes its two extra contexts.
- **Screenshots** moved into `phase3-1-screenshots.spec.ts`, which runs only with `SHOTS=1`, at
  device scale factor 1. Phase 3 captured full pages at 2.625×, about 1874 × 17223 px, roughly
  130 MB per bitmap.
- **Execution:** major suites run sequentially, in the foreground, in four groups that each fit
  the 10-minute command limit. Background runs were what Claude Code stopped while the session
  was idle.
  - a11y, auth hardening and auth runtime;
  - flows and household security;
  - Phase 2 UI and Phase 3 analytics;
  - Phase 3.1 layout (+ screenshots, skipped).

  Each group's global setup resets the isolated `jk_e2e`. One server at a time: the production
  and dev suites never overlapped, and the ports were checked free between runs.
- **Database memory:** PostgreSQL query memory is bounded per transaction (`work_mem` 64 MB only
  inside the coverage query).
- **Benchmark:** the large 2.5 s benchmark was not repeated (Task 12).
- No unrelated applications or PostgreSQL processes were stopped, and no assertion was removed
  or weakened. One assertion was made streaming-safe: section 15.

## 14. Final unit and integration results

| Command | Result (final code, `a8d922b` and the documentation commit) |
|---|---|
| `npm run lint` | 0 problems |
| `npm run typecheck` | 0 errors |
| `npm test` (unit + PostgreSQL integration on `jk_test`, upgrade tests on `jk_upgrade`) | **236 / 236 passed** (16 files) |

New since Phase 3:
- the error-boundary render test;
- the page-guard test for `/print`;
- CSV whitespace, newline and full-width cases;
- coverage across IST midnight (already in late Phase 3);
- bucket start-time assertions;
- the upgrade path now runs through migration 0009.

## 15. Final production e2e results

Run sequentially on the final build against the isolated `jk_e2e`:

| Group | Specs | Result |
|---|---|---|
| 1 | a11y-responsive, auth-hardening, auth-runtime | 21 passed |
| 2 | flows, household-security | 15 passed |
| 3 | phase2-ui, phase3-analytics | 12 passed (see below) |
| 4 | phase3-1-layout (+ phase3-1-screenshots, skipped without SHOTS) | 9 passed, 3 skipped |
| **Total** | | **57 passed**, 0 failed, 3 skipped by design |

- **Server log:** no server-side errors in any group, including the member-access scenario that
  produced `FORBIDDEN` in Phase 3.
- **Screenshot spec with `SHOTS=1`:** 3 / 3 passed (separate run).
- **Group 3 history:** the first run had 1 failure. The Reports page now streams (because of
  `loading.tsx`), and strict mode briefly saw the hidden streamed copy next to the visible one.
  A direct inspection found exactly one disclaimer, and the page never shows two. The assertion
  became `toHaveCount(1)`, which waits for the DOM to settle and still fails on a real duplicate.
  The re-run passed 12/12.

## 16. Final cold-development e2e results

`npm run test:e2e:dev` (cold `next dev`, own `.next-e2e-dev`): **5 / 5 passed** (3.6 min). The
log contains no `frame.join` or "is not a function" error, so the Phase 1.1 login error has not
returned. The dev server on port 3101 stopped cleanly.

## 17. Accessibility results

axe (WCAG 2.0/2.1/2.2 A and AA) reports **no violations**:
- on all six management sections in English, Kannada and Hindi at phone width (Phase 3.1 layout
  spec);
- on the Phase 1.1 and Phase 2 pages (a11y-responsive, phase2-ui);
- on the Phase 3 dashboard pages (phase3-analytics).

Other accessibility points:
- charts keep text summaries and table alternatives;
- the section navigation uses plain anchors with targets at least 44 px;
- loading uses `aria-busy` and a status message;
- errors use `role="alert"`;
- larger-text mode is measured at four sizes.

## 18. Production build results

`npm run build` succeeded on the final code. First-load JavaScript:

| Route | First load |
|---|---:|
| `/app/manage` | 176 kB |
| `/app/manage/family` | 173 kB |
| `/app/manage/activity` | 124 kB |
| `/app/manage/analytics` | 278 kB |
| `/app/manage/device` | 304 kB |
| `/app/manage/reports` | 284 kB |
| `/print/household-report` | 280 kB |

## 19. Dependency audit results

`npm audit`: **0 vulnerabilities**. `package.json` and the lockfile are unchanged in Phase 3.1;
there are no new dependencies and no paid services. One test-configuration change:
`vitest.config.ts` sets the oxc automatic JSX runtime, so component tests can render `.tsx`.
Other checks:
- `npm run test:fw`: detection parity, all checks passed;
- `npm run test:py`: 6 / 6;
- `python scripts/contrast.py`: 33 pass, 0 fail.

## 20. Outstanding performance limitations

The 30-day view at the firmware's real rate (2.5 s, about 1 M readings) is still slow: 14.7 s
measured with intermediate code. The final code was not re-measured at that rate, because the
1.2 M-row seed was stopped for low memory, and that benchmark was not repeated (Task 12). At
10 s readings the final code needs 72 ms for 24 h, 472 ms for 7 d and 1.7 s for 30 d. Phase 3.1
made no rollup or partial optimisation to claim gains.

## 21. Phase 4 hourly-rollup architecture

See [`docs/architecture/PHASE4_HOURLY_ROLLUP_DESIGN.md`](../architecture/PHASE4_HOURLY_ROLLUP_DESIGN.md). It covers:
- per-device hourly aggregation, household scoping, physical/practice separation;
- reading counts and valid-reading counts;
- min and max, with sums and counts for weighted averages;
- coverage across hour boundaries (first and last reading, internal gaps);
- late, out-of-order and duplicate telemetry via dirty hours and idempotent recomputation;
- missing data as absent rows, and the current incomplete hour read from raw data;
- retention, RLS, migration and backfill;
- bounded memory;
- a raw-versus-rollup verification gate before switching.

## 22. Remaining architectural risks

1. **Superuser application connection.** `asService()` (device ingestion, notifications, auth
   bookkeeping, the export audit row) uses the server's own connection, which bypasses RLS.
   Phase 4 direction: least-privilege roles per purpose.
2. **No separate physical database per household.** Isolation is shared-schema RLS. The
   requirement remains outstanding; the repository layer is adapter-ready.
3. **Long-period performance at the firmware rate** (section 20).
4. **The RLS policy rewrite (migration 0008)** relies on one household per account
   (`household_members.user_id UNIQUE`).
5. **Live services unverified:** push, email, Supabase and OAuth were never verified live, and
   there is no MFA. The `TRUST_PROXY` login-window caveat from Phase 2 still applies.
6. **The demonstration flag is operator-set.** Synthetic data inserted without the flag would
   not be labelled, so fixtures and seeds must set it, as all Phase 3.1 fixtures do.

## 23. Confirmation of `jk_dev` preservation

`jk_dev` was not reset, dropped, migrated or written to in Phase 3 or 3.1. The only access was one
read-only transaction on 2026-11-30 that counted migrations and rows (5 migrations, 2 households,
4 memberships, 3 devices). All tests used `jk_test`, `jk_e2e`, `jk_upgrade` and the temporary
`jk_analytics_bench`. The leftover benchmark database was dropped after an interrupted run; only
that exact name was dropped, on localhost.

The upgrade applies 0006, 0007, 0008 and 0009 in order
([`PHASE3_DEV_DATABASE_UPGRADE.md`](../setup/PHASE3_DEV_DATABASE_UPGRADE.md)).

## 24. Git branch and commit details

Branch `feature/phase-3-household-analytics` (nothing pushed, merged or deployed). Phase 3.1
commits after `ed09fc8`:

| Commit | Content |
|---|---|
| `1724844` | screen/print separation, A4 print document, chart, navigation, device-status, demonstration flag, CSV and wrapping changes |
| `3b1eb78` | layout regression suite, security fixture separation, larger-text and print-toolbar fixes |
| `a44f67d` | empty-bucket timestamp fix, print typography, Phase 3.1 screenshots and PDFs |
| `a8d922b` | streaming-safe assertion, lint-clean error-state test |
| (final) | documentation: this report, the Phase 4 rollup design, reporting, README and index updates |

**Files:**
- **Added:** 13 files (print route and layout, `PrintReport`, `FitToWidth`, `SectionNav`,
  `DemoBanner`, `chartModels`, migration 0009, two e2e specs, the fixtures module, the layout
  measurement helper, the error-state unit test, a temporary probe that was later deleted),
  plus 43 screenshots and 3 PDFs in `phase-3-1/`.
- **Modified:** 26 files.
- **Kept unchanged:** the Phase 3 screenshots and PDF in `phase-3/`, as historical evidence.

Start the application (stop the dev server first; never `db:reset` on `jk_dev`):

```powershell
npm run db:migrate
npm run dev
```
