# Raw versus hourly-summary metric equivalence (Phase 4)

Every Phase 3 metric definition in [`ANALYTICS_METRIC_DEFINITIONS.md`](ANALYTICS_METRIC_DEFINITIONS.md)
is unchanged. The hybrid path reproduces the Phase 3 raw path's output **exactly**; the tests compare
the complete `sensor` and `coverage` objects with deep equality.

## Sensor statistics

Per hour (stored or computed from raw by the same SQL function), per bucket and per period:

| Metric | Formula | Combination across hours |
|---|---|---|
| readings, valid gas, device-test, valid environment | counts | sum |
| MQ-6 / MQ-2 minimum and maximum (peaks) | over valid readings | min / max of hourly extremes (true extremes are preserved) |
| MQ-6 / MQ-2 average | Σ value / n valid | Σ hourly sums / Σ hourly counts (never an average of averages) |
| temperature / humidity average | Σ / n over DHT22-valid, non-null values | **exact integer centi-units**: Σ(value × 100) as integers, then ÷ 100 ÷ n |
| last reading in bucket / period | max timestamp | max |

Phase 4 change to the reference path: temperature and humidity sums used to be accumulated in
`float8`; both paths now sum exactly (numeric → integer centi-units). Found by the benchmark data,
whose daily mean temperature is exactly 27.95 °C: float accumulation could round that tie differently
on the two paths. Values are unchanged except that exact ties now round consistently half-up.
Regression test: `phase4-rollups.test.ts` ("exact rounding ties").

## Monitoring coverage

Definition (unchanged): reading *t* covers `[t, min(next reading, t + G))`, clipped to the measured
window `[max(period start, pairing), min(period end, now))`; *monitored* when both gas sensors were valid
at *t*; interruptions are uncovered stretches of at least 1 s, including a leading one; IST-day figures
split segments at IST midnight. G = max(90 s, 3 × max(10 s, 4 × sample interval)).

Decomposition used by the hybrid path:

1. **Inside an hour** (stored): for consecutive readings *tᵢ, tᵢ₊₁* in the same hour,
   `min(tᵢ₊₁, tᵢ + G) − tᵢ` (monitored if *tᵢ* ok) and gaps `[tᵢ + G, tᵢ₊₁)` when ≥ 1 s.
2. **Between hours** (at query time, `stitchCoverage`): from the last reading of one non-empty hour to the
   first reading of the next, with the same formulas, clipped to the window and split at IST midnight.
   Hence a reading inserted into hour H+1 never requires recomputing hour H.
3. **Window edges**: partial hours and the look-back `[lo − G, lo)` are summarised from raw *with
   clipping* (`p_lo`, `p_hi`); stored summaries are used only for whole hours inside the window. A
   look-back hour wholly outside the window contributes only its link.

Sums are float seconds in both paths and per-day values are rounded to milliseconds once, so results are
identical in all tests; the theoretical worst case of a different float summation order is ±1 ms per day.

Hours that cannot be used: partial edges, the current hour, dirty hours, hours before the backfill
horizon, hours whose stored G differs from the current one, and G ≥ 1 hour (forces raw). They are read
raw, never treated as zero.

## Metrics that stay raw

* 15-minute buckets (24-hour views): need sub-hour resolution.
* Latest valid gas / environment reading: index-backed `LIMIT 1`.
* Practice (virtual device) analytics: small, session-bounded.
* Alerts, acknowledgements, notifications, commands: not telemetry.

## Fleet coverage (platform)

Same per-device formulas over whole IST hours after pairing, from summaries only. Pending hours are
removed from both numerator and denominator ("pending evidence", never downtime), and a leading gap
shorter than G after a pending hour is not counted as an interruption (the pending hour may have covered
it). Fleet percentage = Σ monitored / Σ measured device time (device-time weighted). Demonstration
devices are excluded.

## Evidence

| Test | What it checks |
|---|---|
| `tests/unit/rollup-domain.test.ts` | stitching vs a per-second brute-force oracle and `coverageFromTimes()` on 6 randomised multi-day fixtures; IST boundaries; planner rules; bucket merging vs direct grouping |
| `tests/integration/phase4-rollups.test.ts` | hand-computed hours; NULL statistics; idempotence; duplicates; late, out-of-order and concurrent ingestion; interrupted batch; ownership change; backfill; retention; **hybrid == raw** over 4 days of 5 s readings with outages, invalid readings, device-test data, mid-hour pairing, IST midnight, at hourly and daily buckets, before processing, after processing, with late/dirty hours and after reprocessing; exact-tie rounding |
| `tests/unit/platform-domain.test.ts` | fleet weighting, pending evidence, demonstration exclusion |
| `scripts/bench-rollups.ts` | equivalence on ~1.73 M readings; worker validation of 2,000 stored hours against raw |
