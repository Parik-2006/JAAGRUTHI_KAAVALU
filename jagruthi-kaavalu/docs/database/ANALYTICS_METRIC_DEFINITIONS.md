# Household analytics — metric definitions

Every figure on the household dashboard (Overview, Analytics, Device, Reports) and in the CSV
exports is defined here: what it counts, its formula, what is excluded, and what it does
**not** mean. Code: `src/lib/domain/analytics.ts` (pure rules), `src/lib/server/analytics/`
(SQL and composition), `src/lib/domain/insights.ts` (rules for "Things to check").

Jaagruthi Kaavalu is an **academic prototype**. None of these metrics is a safety rating.

## 1. Reporting period

| Preset | Window | Bucket |
|---|---|---|
| `24h` | now − 24 h → now | 15 minutes |
| `7d` (default) | now − 7 d → now | 1 hour |
| `30d` | now − 30 d → now | 1 day |
| `custom` | IST midnight of `from` → IST midnight after `to` (end date included), capped at now | by span: ≤ 26 h → 15 min, ≤ 8 d → 1 h, else 1 day |

- Half-open intervals `[from, to)`; timestamps stored in UTC, displayed in IST (`Asia/Kolkata`).
- Custom periods: whole IST days, at most **31 days**, `from ≤ to`, not starting in the future.
  Impossible dates (e.g. 2026-02-30) are rejected. Errors: `RANGE_INVALID`, `RANGE_TOO_LONG`,
  `RANGE_IN_FUTURE` (HTTP 422; pages show an explanation instead of silently substituting).
- Buckets are aligned to IST midnight (`date_bin(..., origin '2000-01-01 00:00+05:30')`), so day
  buckets are Indian calendar days.
- The same period applies to every section of a page (URL parameters `range`, `from`, `to`).

## 2. Data sources and provenance

| Source | Table | Used for |
|---|---|---|
| Physical device | `sensor_readings` (physical devices only, enforced by trigger) | default for households with a physical device |
| Practice (virtual device) | `simulation_readings` | only when the household has no physical device, or when "Practice" is chosen |

Alert provenance (`alertProvenance()`):

| Provenance | Rule | Counted in household figures? |
|---|---|---|
| `real` | `is_simulation = false` and not `details.software_simulation` | **yes** |
| `test_mode` | physical device in software test mode (`details.software_simulation = true`) | no, reported separately |
| `practice` | `is_simulation = true` | no, only when the Practice source is selected |

Practice data is generated, not measured. It never contributes to physical-device figures,
and practice pages carry a "Practice data" badge and banner.

## 3. Sensor metrics

| Metric | Definition |
|---|---|
| Gas value | raw 12-bit ADC (0–4095) from MQ-6 (LPG) and MQ-2. **Not** ppm, not concentration, not leak volume or consumption. |
| Valid gas reading | `mq6_valid` (for MQ-6 statistics) / `mq2_valid` (for MQ-2) as reported by the firmware |
| Bucket value (chart) | **maximum** valid value in the bucket, so short peaks are not averaged away; min, average and count are in the table view |
| Empty bucket | no readings → `null` → the line breaks. Missing data is never drawn as 0 or joined across. |
| Period min / avg / max | over valid readings in the period; `avg` rounded to 0.1 |
| Latest valid gas reading | most recent reading before the period end with both gas sensors valid |
| Thresholds | the device's configured thresholds (`device_status.mq6_threshold`, `mq2_threshold`), drawn as dashed lines and labelled *prototype reference values, not calibrated safety limits* |
| Temperature / humidity | DHT22, readings with `dht22_valid` only; bucket average (min/max in table); context only, says nothing about gas |

## 4. Connection and monitoring coverage (physical device only)

**Evidence window** `G = evidenceWindowMs(kind, sampleMs)`, the same staleness rule the Home
screen uses: upload interval `U = max(10 s, 4 × sample interval)` (physical) and
`G = max(90 s, 3 × U)`. With the default 2.5 s sampling, `G = 90 s`.

**Measured span** `[lo, hi)` with `lo = max(period start, device paired_at)` and
`hi = min(period end, now)`. If `lo ≥ hi` the device was not paired in the period; no figure.

Each reading at time *t* covers `[t, min(next reading, t + G))`, clipped to `[lo, hi)`:

```
connected  = Σ covered time of all readings
monitored  = Σ covered time of readings with mq6_valid AND mq2_valid
Connected % = connected / (hi − lo) × 100      Monitoring available % = monitored / (hi − lo) × 100
```

- **Interruption** = maximal stretch of `[lo, hi)` not covered by any reading, of at least 1 s
  (shorter gaps are clock rounding between pairing and the first reading). This includes a
  leading gap (pairing → first reading) and a trailing gap (last reading → now when stale).
- **Longest interruption**, **time without readings** (sum of gaps), **interruptions** (count).
- **Daily availability** = monitored ÷ measured time per IST day (partial days use their
  measured part as denominator).
- Practice: no coverage figure ("not measured for practice data").
- No physical device: "No physical device", not 0 % and not 100 %.

Reference implementation and hand-computed tests: `coverageFromTimes()` and
`tests/unit/analytics-domain.test.ts`; SQL version tested in `tests/integration/analytics.test.ts`
(readings at 0/10/20/320 s, G = 90 s, window 400 s → connected 190 s = 47.5 %, gap 110–320 s).

Note: the server-side alert sweeper (`sweepOffline`) raises DEVICE_OFFLINE with a longer
window, `max(90 s, 12 × sample interval)`, so that brief hiccups do not alert the family. The
two rules answer different questions (alerting vs. evidence of monitoring) and are documented
separately on purpose.

## 5. Heartbeat and communication health

The server stores **last contact** (`devices.last_seen_at`) and the current sample interval,
but no heartbeat history, so communication history is derived from readings (section 4).
`sampled_at` is reconstructed on the server from device uptime and receive time, so **network
latency cannot be measured**. RSSI, battery and latency are **not shown**; the dashboard says so.
Online = not `OFFLINE` and last contact within the Home staleness rule.

## 6. Incidents (alerts)

- One `alert_events` row = one incident. The database allows a single active alert per device
  and type, so repeated readings or notifications never create duplicates (no double counting).
- An incident belongs to the period if it **started** in the period.
- Counts by severity (`critical` "Urgent", `warning`, `info`), by type, per IST day; active vs.
  resolved.
- **Duration** (resolved incidents only): `resolved_at − started_at`; median and mean, with n.
- **Zero incidents** is shown as "No incidents recorded", with the explanation that this is not
  proof there was no risk, especially during interruptions.

## 7. Acknowledgement timing

```
time to first acknowledgement = min(alert_acknowledgements.acknowledged_at) − alert.started_at   (≥ 0)
```

Over **real** incidents only. Reported: median, mean, slowest, and "acknowledged *a* of *n*",
plus the number never acknowledged. With no acknowledged incidents the dashboard shows
**"No acknowledgement data"**, never "0 s". Practice runs are excluded entirely, because they
are acknowledged automatically for the person who started them (`simulation.ts`).

## 8. Notifications

From `notification_logs` (one row per alert × member × channel) for **real** incidents
started in the period.

| Shown | Meaning |
|---|---|
| Accepted by push service | `status = sent`, channel push: the push service accepted the message. **Not** proof of delivery, display or reading. |
| Failed | `status = failed`: provider error (raw provider text is never shown) |
| Not sent | `status = skipped`, with a normalised reason: not configured / no device registered / turned off by member / practice / other |
| Accepted % | accepted ÷ (accepted + failed); `null` if no attempts |
| Push configured | server has VAPID keys (`pushReady()`) |
| Readiness | per member: number of live push subscriptions and the push preference, via `household_notification_readiness()` (administrator only; counts and booleans, never endpoints or keys) |

There are no retries in the prototype, so no retry figures are shown.

## 9. Shut-off commands

From `device_commands` with the latest `command_acknowledgements` row: status, requested
time, requester (name only while they are still a member; otherwise "former member or
automatic"), linked alert type, the device's last report. Physical and simulated commands are
labelled and never mixed. **A device reporting EXECUTED/ACKNOWLEDGED is not proof that the
valve moved** unless `valve_hardware_validated` is true; the dashboard shows this caveat.
No new controls were added in Phase 3.

## 10. Zero-denominator rule

`ratio()` and `percent()` return `null` when the denominator is 0, and the UI shows
"Not available" or an explanation. No percentage is ever computed over nothing.

## 11. Things to check (insights)

Deterministic rules in `householdInsights()`; no scores, no predictions, no AI.

| Rule id | Condition | Level |
|---|---|---|
| `noDevice` / `practiceOnly` | no physical device (with / without a virtual one) | attention / info |
| `neverReported` | physical device with no `last_seen_at` (suppresses the rules below) | attention |
| `deviceOffline` | device not online | attention |
| `sensorFault` | current `mq6_valid` or `mq2_valid` is false | attention |
| `noValidGas` | readings in the period but 0 valid gas readings | attention |
| `insufficientData` | 1–11 valid gas readings | info |
| `interruptions` | ≥ 3 interruptions | attention |
| `lowCoverage` | monitoring available < 90 % | attention |
| `activeAlerts` | an incident that started in the period is still active | attention |
| `unacknowledged` | real incidents with no acknowledgement | attention |
| `repeatedWarnings` | ≥ 2 real POSSIBLE_LEAK incidents | attention |
| `pushNotConfigured` | server has no VAPID keys | info |
| `membersWithoutPush` | push configured and members with push on but no subscription | info |
| `invitationExpiring` | pending invitation expires within 24 h | info |

Attention items are listed first. When nothing matches, the dashboard says nothing needs
attention *based on the data received*; it never says the home is safe.

## 12. Retention

Raw readings are kept 30 days by default (`purge_old_readings`), so a 30-day period or an
older custom period can be incomplete. Reports state this limitation.
