# Household reporting: printable report and CSV exports

## Printable report (`/app/manage/reports`)

A household monitoring **summary** for one period (same `range`/`from`/`to` parameters as the
Analytics page). "Print or save as PDF" opens the dedicated A4 document, which is printed or saved
as PDF through the browser's own print dialog. This
costs nothing, works offline, and uploads nothing. No PDF library or service is used.

It is deliberately **not** called a certificate. The page carries the disclaimer:
*"Summary of data recorded by an academic prototype. It is not a safety certificate,
inspection report or proof that the home is free of gas leaks."*

### Contents

1. Header: original logo, household name, period (IST), generated time, data source.
2. Disclaimer.
3. Summary: monitoring available, interruptions, incidents, typical time to first acknowledgement.
4. Things to check (deterministic insights).
5. Device: name, redacted serial, type, last communication, readings and valid readings.
6. Gas sensor chart (raw ADC, per-interval maximum, device thresholds as prototype references).
7. Temperature and humidity charts.
8. Connection and monitoring: coverage, daily availability, longest interruptions, definition.
9. Incidents and acknowledgement timing (with sample sizes).
10. Notifications: configuration, outcomes, readiness.
11. Shut-off commands (up to 15) with the valve-validation caveat.
12. Limitations (raw ADC is not concentration; gaps are unknown periods; accepted is not read;
    command reports are not proof of valve movement; practice and test-mode data are excluded;
    30-day raw retention).

### Screen and print architecture (Phase 3.1)

Phase 3 printed the screen page with print CSS. That produced a broken PDF: in print, the
app-shell grid kept its two columns with the navigation hidden, so the report was squeezed into
the 240 px navigation column. Phase 3.1 separates the two media:

| | Screen: `/app/manage/reports` | Print: `/print/household-report` |
|---|---|---|
| Layout | inside the app shell; responsive | no app shell; one A4 sheet (`PrintReport.tsx`) |
| Charts | `ChartCard variant="screen"` (responsive width, tooltip, table view) | `ChartCard variant="print"`: fixed widths for the A4 content area (680 px full, 332 px half), no tooltip or buttons |
| On a phone | normal responsive page | the A4 sheet is scaled down to fit (`FitToWidth`, CSS `zoom`); print resets zoom to 1 |
| Ctrl+P | prints a one-line pointer to the print layout | `@page { size: A4; margin: 14mm }`; toolbar and emergency overlay not printed |
| Data | `householdAnalytics()` | the same function, called once (one snapshot) |

Both pages share the chart definitions (`chartModels.ts`) and the analytics payload. No
calculation is duplicated. The print document keeps the live emergency overlay on screen and
guards itself (administrators only). The app shell becomes a single block in print, so other
pages also print at full width.

### Print structure

1. **Header:** logo, "Household monitoring summary", household name, period, generation time,
   data classification (physical, practice, or synthetic demonstration), time zone. Then the
   academic-prototype disclaimer, plus a demonstration notice where applicable.
2. **Summary:** four metric tiles, device information (including status when generated), and
   "Things to check".
3. **Sensor analytics:** gas chart (raw ADC, thresholds as prototype references),
   min/average/max, temperature and humidity side by side, measurement notes.
4. **Monitoring and incidents:**
   - coverage tiles and the measured span;
   - daily availability (partial days lighter);
   - longest interruptions table;
   - incidents per day (integer axis, explicit zero days) and severity table;
   - acknowledgement statistics;
   - notification outcomes and readiness.
5. **Commands and limitations:** command table (source, status, device report, requester), the
   valve-validation caveat, limitations, and a footer.

Pagination is natural. Tiles, figures, table rows and two-column blocks avoid page breaks
inside them; whole sections do not. The demonstration dataset prints as 3 well-filled A4 pages
in English, Kannada and Hindi (`docs/reports/screenshots/phase-3-1/report-print-a4-*.pdf`,
inspected page by page). The e2e test checks:
- the A4 content width (no element outside the sheet at 688 px);
- that no controls are visible in print;
- zoom 1 in print;
- the same page count from phone-sized and desktop-sized windows.

## CSV exports (`/api/household/export/{dataset}`)

| Dataset | Rows | Columns |
|---|---|---|
| `readings` | physical readings in the period | `sampled_at_utc, device_kind, data_source, mq6_raw_adc_0_4095, mq2_raw_adc_0_4095, mq6_valid, mq2_valid, temperature_celsius, humidity_percent, dht22_valid, mq6_device_threshold_adc, mq2_device_threshold_adc` |
| `alerts` | incidents started in the period (≤ 1000) | `started_at_utc, resolved_at_utc, type, severity, status, provenance, device_kind, first_acknowledged_at_utc, acknowledgement_count` |
| `availability` | one row per IST day | `date_ist, measured_seconds, connected_seconds, monitored_seconds, monitored_percent` |
| `notifications` | notification log rows for incidents in the period | `logged_at_utc, alert_started_at_utc, alert_type, alert_provenance, channel, outcome, reason` (`accepted_by_push_service` instead of "sent") |
| `commands` | physical and simulated commands | `requested_at_utc, source, status, delivered_at_utc, executed_at_utc, finished_at_utc, failure_reason, linked_alert_type, last_device_report, device_report_accepted` |
| `activity` | household audit events in the period (no account events) | `at_utc, event, outcome, actor` |

Files: UTF-8 with BOM (opens correctly in Excel), CRLF line endings, file name
`jagruthi-kaavalu_<dataset>_<from>_<to>.csv` (IST dates). Security controls:
`docs/security/HOUSEHOLD_ANALYTICS_AUTHORIZATION.md`.
