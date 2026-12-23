# Research data privacy (Phase 4)

## Eligibility (checked in the database at generation time)

A household's telemetry is research-eligible only while **all** hold: `research_consent = true` (set
by its administrator, audited), not archived, not a demonstration household. Anything else is excluded
by default (default deny). Withdrawing consent excludes the household from every later export; exports
already downloaded cannot be recalled (stated in the UI).

```mermaid
flowchart TD
  A[System administrator: period + purpose] --> B[POST /api/system/research/export]
  B --> C[platform_research_dataset: assert_system_admin]
  C --> D{household consent now,<br/>not archived, not demonstration}
  D -- no --> X[excluded]
  D -- yes --> E{hour contains device-test readings?}
  E -- yes --> X
  E -- no --> F[hourly summary row<br/>salted device key, hour precision]
  F --> G[research_exports: purpose, dataset, period, rows, exclusions]
  G --> H[CSV, private no-store, formula-safe]
```

## What an export contains

Hourly summaries only: random-per-export device key (SHA-256 of a fresh 32-byte salt + device id,
12 hex characters), hour start, reading counts, MQ-6/MQ-2 min/max/average (raw ADC counts, not ppm),
temperature and humidity min/max/average, in-hour connected/monitored seconds. **Not included**: names,
emails, household identifiers or references, device ids or serials, sequence numbers, minute-level
timestamps, alerts, commands.

Keys differ between exports (tested), so two exports cannot be joined on the key.

## Lab-session export (existing, tightened)

`/api/system/sessions/[id]/export` (engineering lab sessions, raw readings) now refuses (403
`RESEARCH_CONSENT_REQUIRED`) when any of the session's readings belongs to a household without current
consent, an archived household or a demonstration household. Readings of unassigned lab devices are not
household data. It now uses the hardened CSV escaping.

## Provenance in the research summary

Eligible physical · device test (excluded) · not consented/archived · demonstration (synthetic) · lab
devices · practice simulation. Simulated and practice data are never treated as experimental evidence;
no accuracy claims are made.

## Remaining re-identification risks

Removing names does not make data anonymous. Hour-level activity patterns (cooking times, absences),
device count per household and small cohorts can identify a home when combined with outside knowledge.
Mitigations: hour precision, no household linkage, per-export keys, purpose recording, bounded size
(50,000 rows). Not done: k-anonymity on the export itself, differential privacy, contractual controls.
Exports should be shared only under an approved research protocol.
