# Simulation engine

The whole product can be demonstrated without an ESP32.

## Modes and isolation

| Mode | Who | Device | Data stored as |
|---|---|---|---|
| Practice | household members, 4 simple missions | the household's virtual device | SIMULATED |
| Synthetic (25 scenarios) | system admin | lab virtual device (no household) | SIMULATED |
| Recorded-data replay | system admin, CSV `mq6,mq2,temperature,humidity,ir` | lab virtual device | REPLAY |
| Physical monitoring | real ESP32 | physical device | REAL / REAL_DURING_SOFTWARE_SIM |

Isolation is enforced in the database, not by a toggle: virtual devices are a separate `device_kind`; simulation data lives in `simulation_readings`; triggers reject real readings from virtual devices, simulated readings from physical ones, simulation sessions on physical devices, and any command or alert whose `is_simulation` flag disagrees with the device. Simulated acknowledgements are accepted only for simulated commands, and always carry `valve_mode = simulated`.

## Engine

```mermaid
flowchart LR
  F["scenario.frame(step, rng(seed, step))"] --> V["advance(state, frame)<br/>lib/domain/simulation.ts"]
  V -->|same detector as firmware| W{warning?}
  W --> C[60 s local countdown<br/>simulation only]
  V -->|link down| BUF[device buffer, 240 readings]
  V -->|link up| UP[upload buffered + current]
  UP --> DB[(simulation_readings, alerts)]
  CMD[(device_commands)] --> VV[virtual valve: deliver → execute → ack]
```

- Deterministic: the RNG is seeded per `(seed, step)`, so results do not depend on how ticks are batched. Unit tests replay scenarios and compare output byte for byte.
- Readings are injected into the real experimental algorithm (3 consecutive samples above `baseline + max(100, 30 %)`); nothing forces a warning directly.
- The virtual device keeps detecting during network or backend outages and uploads its buffer on reconnection, so alerts reach the backend late, as they would in reality.
- Power loss: the normally-closed valve closes, and stays closed when power returns.
- Ticks are driven by the open page (1 request/s, steps = speed × 0.4, capped at 20), which works on serverless hosting. Runs that receive no tick for 5 minutes stop, and finished or stopped runs reset the virtual device so no simulated alert lingers.
- Custom input (system admin) overrides frame values for MQ-6, MQ-2, temperature, humidity and IR.

## The 25 scenarios (`src/simulation/scenarios.ts`)

1 normal ambient · 2 gradual MQ-6 · 3 gradual MQ-2 · 4 both increase · 5 short spike (2 samples, must not warn) · 6 persistent abnormal · 7 stuck sensor · 8 sensor disconnected (ADC 0) · 9 ADC saturation (4095) · 10 DHT22 failure · 11 IR object (no effect on protection) · 12 ESP32 disconnected · 13 network failure · 14 backend unavailable · 15 notification denied · 16 notification failed · 17 user acknowledges (protection continues) · 18 user ignores (local isolation after 60 s) · 19 three concurrent shut-off requests (one command) · 20 simulated valve closure · 21 simulated valve failure (FAILED, never "executed") · 22 power failure · 23 delayed acknowledgement · 24 duplicate command (same idempotency key) · 25 expired command (network down until expiry → EXPIRED).

Reference baselines: MQ-6 239, MQ-2 775, 27.1 °C, 44.6 %RH. Ambient noise is sized to the recorded envelope (MQ-6 222-247, MQ-2 746-791).
