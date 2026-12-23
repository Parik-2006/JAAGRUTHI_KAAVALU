# Provisional experimental gas / smoke anomaly detection

Status: **experimental prototype**. It indicates an *anomaly* in the MQ-6 / MQ-2 readings. It does **not**
confirm LPG leakage or fire, and the lighter recordings it was tuned on are a stand-in for gas / smoke
exposure, not confirmed LPG or fire data. The warning is always labelled
"Possible gas / smoke hazard — experimental detection".

## Where the logic lives (modular)

| Part | File |
|---|---|
| Detector (authority on the board: drives red LED + buzzer) | `firmware/jk_live_usb/experimental_detector.h` (pure C++, no Arduino calls) |
| Same detector in TypeScript (replay, tests) | `src/lib/domain/experimental-detection.ts` (`Detector` interface for future LPG / cooking / ML detectors) |
| Dataset replay + firmware parity | `npm run validate:experimental` (`scripts/validate-experimental.ts`) |
| Host C++ checks | `npm run test:fw` (`firmware/test/experimental_test.cpp`) |

Thresholds are configuration (`jkx::ExpConfig` / `DEFAULT_EXP_CONFIG`); the unit test fails if the two
copies differ, and the validator replays the datasets through both and requires sample-by-sample equality.
Try other values without changing code:
`npm run validate:experimental -- --mq6 750 --mq2 2000 --mq6-clear 650 --mq2-clear 1650 --trigger 3 --clear 4 --warmup 120`.

## Rule

| | Value | Why |
|---|---|---|
| Trigger | MQ-6 ≥ **700** ADC **or** MQ-2 ≥ **1800** ADC | above every settled clean-air reading, below every lighter peak |
| Consecutive valid samples to trigger | **3** (7.5 s at 2.5 s) | single spikes are ignored |
| Recovery (hysteresis) | MQ-6 < **650** **and** MQ-2 < **1650** | readings hovering just under the trigger keep the alarm latched |
| Consecutive valid samples to clear | **4** (10 s) | |
| Valid sample | both ADCs > 5 (sensor connected) and uptime ≥ **120 s** | the MQ-2 power-on transient |
| Temperature | ≥ **30 °C** is reported as supporting evidence only | never triggers or clears |
| Clean-air baseline (`B`) | not required (configurable: `requireBaseline`) | the absolute rule works before calibration |

It runs **alongside** the existing calibrated relative rule (baseline + 30 %, 3 high readings). Either one
drives the red LED and buzzer; neither can clear the other. `B` is refused while any warning is active.
The mode is off until `E` is pressed (kept in the ESP32's flash across restarts), so it is only enabled
deliberately after validation.

## Dataset analysis (`P:\5TH SEM MAIN EL\DATASET`, read-only)

| Recording | n | MQ-6 min / max / mean / sd | MQ-2 min / max / mean / sd | Temp max | Calibration |
|---|---|---|---|---|---|
| Normal air (uptime 3–410 s) | 164 | 335 / 575 / 358 / 34 | 255 / **3120** / 1244 / 377 | 27.4 | uncalibrated |
| Lighter 1 (413–718 s) | 123 | 335 / 991 / 611 / 153 | 1151 / 4093 / 1730 / 461 | 28.1 | uncal. → calibrating → calibrated |
| IR hand (720–1138 s) | 168 | 386 / 667 / 488 / 64 | 1239 / 1740 / 1375 / 96 | 28.4 | calibrated (recalibrated mid-way) |
| IR hand extra telemetry | 15 | 422 / 485 / 466 / 18 | 1245 / 1338 / 1280 / 25 | 28.4 | calibrated |
| Lighter 2 (no uptime) | 44 | 335 / 1106 / 692 / 105 | 1172 / 2438 / 1392 / 280 | 29.4 | uncalibrated |

Findings:

* **Warm-up**: normal air starts with MQ-2 at 3120 and stays ≥ 1800 for the first 10 samples (~25 s). With
  700 / 1800 and no warm-up gate this would be a false alarm; with the 120 s gate there is none.
* Settled clean air: MQ-6 335–361, MQ-2 977–1360.
* **Normal air → lighter 1 → IR hand is one continuous session** (uptime continues). The IR-hand file's first
  readings (MQ-6 667, MQ-2 1740) are the lighter's residual gas decaying, not clean air. IR hand detection
  does not raise either gas reading.
* Temperature never reached 30 °C (max 29.4), so it cannot be used as a trigger with this data.
* Raising the candidates to 750 / 2000 would miss two of the three releases in lighter 2; lowering to
  650 / 1800 trips on the IR-hand residual tail. 700 / 1800 were kept.

Replay with the chosen rule (`npm run validate:experimental`):

| Recording | Elevated runs (≥ 700 / 1800) | Incidents |
|---|---|---|
| Normal air | 1 run of 10 (power-on transient) | **0** |
| IR hand / IR hand extra | none | **0** |
| Lighter 1 | 6 runs (5 of ≥ 3) | **3** (hysteresis merges releases during a continuing exposure) |
| Lighter 2 | 4 runs (3 of ≥ 3) | **1** (residual MQ-6 650–690 keeps it latched to the end of the recording) |
| Continuous session normal → lighter 1 → IR hand | | 3; the last clears 6 samples into the IR-hand file |

Firmware parity: 5/5 files identical sample by sample.

## App behaviour

* Bridge: firmware 1.1.0 adds `xm xi xa xn xr x6 x2 xh6 xh2 xt xts xw` to the `@JK` line (older firmware
  still works). An experimental anomaly is a real local warning; the `1` simulation is a software
  simulation only when no real rule is active.
* Server: one `POSSIBLE_LEAK` alert per ongoing incident (`details.detection` lists `experimental` /
  `relative`). If a real reading arrives while a device-test alert is open, the test alert is closed and a
  genuine one opened. Software-simulation alerts are recorded but **not pushed** to the household.
* Storage: `sensor_readings.exp_*` columns (tenant migration 0004, shared migration 0018).
* UI: the existing red emergency banner and overlay (every page, including Home and Dashboard), the
  Dashboard alarm banner, Alerts / History entries and the incident page use the experimental label when
  only the experimental rule raised the incident. Diagnostics show mode, trigger and recovery levels, the
  high-reading count and temperature support; the gas graph shows the experimental levels as dotted lines.

## Safe testing

Validate with `npm run validate:experimental` (recorded CSV replay) and the automated tests (simulated
telemetry). Do not release gas or use a flame to test.

On the hardware, `X` (experimental self-test) feeds 6 synthetic elevated MQ-6 readings (760 ADC) to the
experimental detector only: after 3 readings the red LED and buzzer come on and the website shows the
experimental warning; after the 6 synthetic readings the detector sees the real (clean) readings again and
clears after 4 of them (the real recovery rule). The stored readings are the real ones; the episode is
reported as a device test (`EXPERIMENTAL_SELF_TEST`), so it is kept apart from real incidents, analytics
and push notifications. `0` stops it early. `X` is refused while experimental detection is off, during the
120 s warm-up, or while any warning is active.
