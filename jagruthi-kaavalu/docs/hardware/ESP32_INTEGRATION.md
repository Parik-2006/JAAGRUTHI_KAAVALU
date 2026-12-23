# ESP32 integration

Status: firmware written; detection logic verified on the host against the TypeScript version; not compiled for ESP32 here (no toolchain available offline) and not flashed. Relay, solenoid and buzzer remain unvalidated.

## Pin map (unchanged)

MQ-6 GPIO34, MQ-2 GPIO35 (ADC1, input-only, 11 dB attenuation), DHT22 GPIO27, IR GPIO14, LEDs red 33 / green 23 / blue 19, buzzer 25, relay 26 (proposed), manual button 32 (proposed, INPUT_PULLUP, button to GND).

## Hardware notes found while integrating

- MQ module AO can reach about 5 V. Fit a divider (for example 10 kΩ / 20 kΩ) into GPIO34/35, then recalibrate baselines with serial `B`; the recorded 239/775 baselines will change.
- ESP32 ADC is non-linear near both rails, which is another reason the firmware treats ≤5 and ≥4090 as saturated.
- The JQC3F-05VDC-C coil draws roughly 70-90 mA at 5 V: drive it through an NPN transistor (or a relay module with a driver) with a flyback diode, never directly from GPIO26.
- Buzzer: a passive buzzer needs a PWM tone (`tone()` is used), an active 5 V buzzer may need a transistor. `BUZZER_VALIDATED = false` until fixed.
- Many IR proximity modules pull their output LOW when an object is present and some run at 5 V; check the level (3.3 V max on GPIO14) and set `IR_PULLS_LOW_ON_OBJECT`.
- DHT22 occasional read failures are reported (`dht_valid=false`) and never affect gas detection.

## Firmware structure (`firmware/jagruthi_kaavalu/`)

- `loop()` on core 1: sampling every 2.5 s (16-sample ADC average), detection (`detection.h`), LEDs, buzzer, button, virtual valve. Never waits on the network.
- `networkTask` on core 0: Wi-Fi, NTP (IST), event queue (immediate path), batched telemetry every 10 s from a 240-reading ring buffer, command handling, pairing-code requests. HTTP timeouts 4 s.
- Valve: `VALVE_HARDWARE_VALIDATED = false` keeps GPIO26 LOW. Shut-off commands and the 60 s countdown change the virtual valve state only; acks report `valve_mode: "simulated"` and `relay_state: null`.
- Boot: relay off first; valve state starts closed (`REQUIRE_RESTORE_AFTER_BOOT`); restore needs a 5 s button hold with no active warning.
- Serial: `B` baseline, `1`/`0` software leak simulation, `P` pairing code, `S <uuid>` research session, `R` status.

## Bring-up steps

1. Provision the device in the engineer console (or use the seeded `JK-ESP32DEMO`), copy DEVICE_ID and DEVICE_SECRET into `secrets.h`.
2. Set `API_BASE` (LAN `http://<laptop-ip>:3000` for development; HTTPS + `ROOT_CA_PEM` otherwise).
3. Flash, open serial at 115200, wait for warm-up, run `B` in clean air.
4. Press `P` (or use the provisioning code) and pair from Manage household → Device.
5. Watch Live telemetry in the engineer console. Use `1` / `0` to exercise warnings without gas; those readings are stored as REAL_DURING_SOFTWARE_SIM and alerts carry a "Device test mode" badge.

Never release LPG to test the sensors. Supervise the breadboard; do not leave it running unattended.

## Enabling the physical valve later

Only after a documented test of relay driver, flyback, separate 12 V supply and fail-closed behaviour: set `VALVE_HARDWARE_VALIDATED = true` in firmware and `update devices set valve_hardware_validated = true where id = …` by SQL. There is intentionally no UI for this.
