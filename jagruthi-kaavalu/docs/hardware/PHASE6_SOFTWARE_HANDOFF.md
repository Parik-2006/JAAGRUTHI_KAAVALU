# Phase 6 software handoff (hardware integration)

**Phase 6 has not started.** This document records what the software provides for hardware work, what has and has not been verified, and the preconditions that the Phase 5.1 acceptance package sets before Phase 6 may begin.

## 1. Preconditions for starting Phase 6

1. The owner has reviewed the Phase 5.1 acceptance package (master report §54).
2. The `jk_dev` adoption (`docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md`) is done and verified, **or** the owner explicitly approves a documented alternative (for example: Phase 6 bench work against a fresh database set up with `FINAL_LOCAL_SETUP_GUIDE.md`).
3. Separate, written authorisation for any work with the ESP32 prototype, supervised, on a bench. **No gas is ever released or connected.**

## 2. What the software provides

| Interface | Contract | Verified by |
|---|---|---|
| Provisioning | System admin `POST /api/system/devices {name}` → serial, device id, secret (shown once), pairing code; secret rotation and pairing-code reissue in the console | `flows.spec.ts`, Phase 4 console tests |
| Pairing | `POST /api/device/pairing-code` (device), `POST /api/household/devices/pair {code}` (household admin); a code pairs once | flows, e2e-tenancy test 3 (double pairing refused) |
| Telemetry | `POST /api/device/telemetry`, `Authorization: Bearer <device_id>.<secret>`; batched readings with `boot_id` and `sequence_number` (duplicates ignored), raw ADC (0–4095), validity flags, DHT22; `local_warning: true` opens `POSSIBLE_LEAK` | flows "device API over HTTP", database-mode tests |
| Events | `POST /api/device/events` (boot, warning, valve, software simulation) | flows |
| Commands | `GET /api/device/commands` → queued shut-off requests with a nonce; `POST /api/device/commands/ack {command_id, nonce, result: "executed"\|"failed", relay_state, valve_mode}` | e2e-tenancy test 4, database-mode tests, `household-security.spec.ts` (a device cannot see or acknowledge another device's commands) |
| Offline detection | `/api/cron/offline-check` (needs `CRON_SECRET`) or the tenancy worker's sweep opens `DEVICE_OFFLINE` | database-mode "offline sweep" test |
| Detection logic parity | `firmware/jagruthi_kaavalu/detection.h` vs the TypeScript simulation | `npm run test:fw` (host compile, no hardware) |

Firmware structure, pin map and bring-up steps: [ESP32_INTEGRATION.md](ESP32_INTEGRATION.md). Limits: [PROTOTYPE_SAFETY_LIMITATIONS.md](PROTOTYPE_SAFETY_LIMITATIONS.md).

## 3. Software behaviour that hardware work must not change

- The UI never claims that gas is off or a valve closed. A device acknowledgement is reported as "the device reported that it carried out the request", with "a device report does not prove the gas is physically off".
- Shut-off requests are not queued while the phone is offline; expired commands are never delivered (including after a restore).
- No remote valve **reopening** exists, and none may be added. Restore after a shut-off is a local 5 s button hold with no active warning.
- `VALVE_HARDWARE_VALIDATED = false` in firmware and `devices.valve_hardware_validated = false` in the database keep the relay pin LOW and label the valve "not yet installed" / "simulated". There is intentionally no UI to change this.
- Emergency guidance (leave first, 1906 / 112 / 101 / 108) is shown regardless of device state.

## 4. Not verified in software phases (to be planned in Phase 6)

| Item | Status |
|---|---|
| Firmware compiled for ESP32 and flashed | not done (no toolchain offline) |
| Real MQ-6 / MQ-2 readings, baselines, voltage divider on GPIO34/35 | not done |
| Wi-Fi upload, NTP, ring buffer under real network loss | not done |
| Relay driver, flyback diode, separate 12 V supply, fail-closed behaviour | not done; required before `VALVE_HARDWARE_VALIDATED` |
| Buzzer, IR sensor levels, manual button | not done |
| HTTPS with `ROOT_CA_PEM` against a hosted server | not done |
| Sensor calibration (ppm) | not claimed anywhere; values stay raw ADC |

## 5. Suggested Phase 6 verification order (no gas)

1. Flash with a test device from the engineer console; confirm pairing and telemetry on a test household.
2. Serial `1` / `0` (software leak simulation): readings are stored as `REAL_DURING_SOFTWARE_SIM`, alerts carry "Device test mode".
3. Shut-off request from the app: the device acks with `valve_mode: "simulated"`, `relay_state: null`.
4. Network loss and recovery: ring-buffer upload, duplicate suppression by `boot_id` + `sequence_number`, offline alert after the evidence window.
5. Only after a documented bench test of the relay circuit with no gas connected: consider enabling `VALVE_HARDWARE_VALIDATED`.
