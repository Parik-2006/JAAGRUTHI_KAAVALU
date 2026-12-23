# Live hardware dashboard: ESP32 over USB serial

Status (2026-12-16): firmware compiled for ESP32 Dev Module (esp32 core 3.3.12, 21% flash); bridge, API,
storage and dashboard implemented and tested with unit and integration tests. End-to-end with the physical board
is tested by the owner.

## Architecture

```
ESP32 (firmware/jk_live_usb)  --USB COM10, 115200-->  npm run bridge (laptop)
   one "@JK {json}" line per 2.5 s reading                 |  POST /api/device/telemetry
   + the readable block (as JK_07)                         |  Authorization: Bearer <device id>.<device secret>
                                                           v
                                          Next.js API (existing device authentication and ingestion)
                                                           |  household database of the device's pairing
                                                           v  (database-per-household mode; RLS)
                                          sensor_readings / device_status / alert_events
                                                           |
            /app/dashboard  <--GET /api/household/live?after=<id> every 2 s (member session, household RLS)
            /app (Home)     <--GET /api/household/status (unchanged; the physical device is shown first)
```

Why USB and not Wi-Fi: the sketch on the board (CODES/JK_07) has no networking. The repository's Wi-Fi firmware
(`firmware/jagruthi_kaavalu`) was never flashed and uses a different pin map (buzzer GPIO25, relay GPIO26), while
the working board has an active-LOW buzzer on GPIO26. The USB bridge keeps the working pin map and needs no Wi-Fi
credentials, LAN address or firewall change. The device still authenticates exactly as a Wi-Fi unit would.

Only one program can open COM10. The bridge replaces Arduino Serial Monitor: it shows the board's output and
sends what you type (B, 1, 0) to the board. Close Serial Monitor and Serial Plotter before starting it; Arduino
IDE uploads also need the port, so stop the bridge (Q) before uploading.

## Firmware changes (firmware/jk_live_usb, based on JK_07)

Pins unchanged: MQ-6 34, MQ-2 35, DHT22 27, IR 14 (LOW = object), LEDs red 33 / green 23 / blue 19,
buzzer 26 active LOW. Calibration (B, 20 samples, threshold = baseline + max(100, 30%)) and the alarm rule
(three consecutive readings at or above either threshold) are unchanged.

- Green LED ON from power-up (system running; not a safety indication). JK_07 only lit it after calibration.
- Blue LED blinks (250 ms) while the IR sensor detects an object, OFF otherwise. JK_07 held it steady ON.
- Red LED and buzzer: gas alarm or the `1` simulation (unchanged).
- Non-blocking: the 20-sample ADC average is spread over 100 ms of loop passes (JK_07 blocked ~200 ms with
  `delay(5)`), and a 2 KB serial transmit buffer keeps printing from stalling the blink.
- Calibration also fails when a baseline is at the bottom rail (≤ 5, sensor unpowered or disconnected).
- One machine-readable line per reading: `@JK {"v":1,"fw":…,"boot":…,"seq":…,"mq6":…,"b6":…,"t6":…,"t":…,"h":…,
  "ir":…,"g":…,"r":…,"bl":"off|blinking","bz":…,"hc":…,"hr":3,"cal":"waiting|calibrating|ready|failed","sim":…,
  "warn":…,"st":…}`. These are the states the firmware is driving at that moment.

### Why the baseline and thresholds were 0

JK_07 sets them only after the `B` command, and `B` had not been sent: "WAITING FOR BASELINE" is the expected
state, not a fault. Calibration stays manual on purpose (automatic calibration in air that may contain gas would
set a wrong baseline). The dashboard shows gas monitoring as "Not ready" until the firmware reports a valid
baseline and non-zero thresholds.

## Telemetry mapping

| Firmware | Telemetry API | Stored (sensor_readings) |
|---|---|---|
| mq6, mq2 | readings[].mq6/mq2, `*_valid` = value > 5 | mq6_adc, mq2_adc, mq6_valid, mq2_valid |
| b6, b2, t6, t2 | baselines, thresholds | mq6/mq2_baseline, mq6/mq2_threshold |
| t, h, dht | readings[].t/h, dht_valid | temperature_celsius, humidity_percent, dht22_valid |
| ir | readings[].ir | ir_detected |
| g, r, bl | readings[].leds {r,g,b = bl≠off}, blue_mode | green/red/blue_led_state, **blue_led_mode** |
| bz | readings[].buzzer | buzzer_state |
| hc, hr | high_count, high_required | **high_reading_count, high_reading_required** |
| cal | warming_up = cal≠ready, baseline_ready | quality flag `warming_up`, **baseline_ready** |
| st | readings[].status | system_status |
| warn or sim | local_warning (opens/clears POSSIBLE_LEAK) | alert_events |
| sim | software_simulation | data_source REAL_DURING_SOFTWARE_SIM |
| boot, seq, up | boot_id `usb-<boot>`, seq, uptime_ms | boot_id, sequence_number, sensor_uptime_s |
| (laptop clock) | readings[].ts | sampled_at |
| fw | firmware_version | firmware_version |

**Bold** = new nullable columns (tenant migration `0003_live_hardware_dashboard`, shared migration
`20261216000017`; `TENANT_SCHEMA_VERSION` = 3). Older firmware leaves them NULL. No valve or relay is fitted:
the bridge reports `valve: unknown / simulated` and `relay: null`.

## One-time setup

1. **Register and pair** (household administrator, no system console needed): open **Dashboard** (or
   Manage household → Device), enter a device name and press **Register my ESP32**. The server creates a new
   physical unit, pairs it to *your* household through the normal pairing function (household-admin check,
   one active physical device per household, `device.register` + `device.pair` audit rows, household-database
   attach in database mode) and shows the device ID and secret **once**. Copy them into
   `jagruthi-kaavalu/.env.device.local` (git-ignored; the web server does not read it):

   ```
   JK_DEVICE_ID=<device uuid>
   JK_DEVICE_SECRET=<secret>
   JK_SERIAL_PORT=COM10
   ```

   Household members cannot register devices (refused and audited); they see the live readings once the unit
   reports. Registration is rate-limited (5 per hour per administrator and per household). Lost the secret?
   Use **Replace** on the device card (revokes the old credential), then register again.

2. **Alternative (system console)**: a system administrator can still provision a unit or rotate a secret in
   Engineering console → Devices; the household administrator then enters the pairing code in Manage
   household → Device, or runs the bridge and presses `P` for a fresh 10-minute code. Until a device is
   paired the server accepts its uploads but discards the readings (the bridge says so).

3. **Firmware**: open `firmware/jk_live_usb/jk_live_usb.ino` in Arduino IDE, board "ESP32 Dev Module", port
   COM10, Upload. (Libraries: "DHT sensor library" and "Adafruit Unified Sensor", already installed.)
   Close Serial Monitor afterwards.

## Daily start

```
npm run dev:all          # terminal 1: web app + worker
npm run bridge           # terminal 2: COM10 -> app (close Arduino Serial Monitor first)
```

Wait for the MQ sensors to warm up (a few minutes after power-up), then type `B` + Enter in the bridge window in
clean air. After 20 samples (~50 s) the dashboard shows "Ready (baseline set)" with real thresholds.

Bridge keys: `B` baseline, `1` simulate leak, `0` stop simulation, `E` experimental detection on/off,
`X` experimental self-test, `P` pairing code, `H` help, `Q` quit. Experimental detection (firmware 1.1.0):
see `EXPERIMENTAL_DETECTION.md`.
`npm run bridge -- --quiet` prints one summary line per reading instead of the readable block;
`--port COM7` uses another port.

## Wi-Fi uplink (firmware 1.2.0, optional)

The same sketch can post the readings itself, with the same device credential and the same request body as the
bridge (`telemetry_body.h`, compared with `protocol.ts` by `tests/unit/wifi-uplink.test.ts`).

1. Add `JK_WIFI_SSID` and `JK_WIFI_PASSWORD` to `.env.device.local`. The network must be 2.4 GHz (the ESP32 has no
   5 GHz radio) and the laptop must be on it too.
2. Close the bridge (Q) and Serial Monitor, then run `npm run firmware:flash`. It detects the laptop's address,
   writes the git-ignored `secrets.h`, compiles and uploads. Run it again when the laptop's address changes.
3. Set the baseline again after the warm-up (`npm run bridge`, then B): an upload restarts the board.

Only one path uploads. While Wi-Fi is on the bridge only displays; `W` in the bridge switches between them. The
network code runs on the other CPU core, so the alarm, LEDs and buzzer work without any network; up to 10 minutes
of readings are kept during an outage. Traffic is plain HTTP on the local network: use a password-protected network
you trust. Do not flash `firmware/jagruthi_kaavalu` on this board: it drives GPIO26 LOW, which is the buzzer here.

## Testing the three scenarios safely

Never release LPG, use a lighter near the sensors or operate a gas supply.

1. LPG leakage indication: type `1` in the bridge. Red LED and buzzer turn on; the dashboard shows "Test mode
   alarm (simulation)"; a POSSIBLE_LEAK alert with the device-test badge is raised and household members may be
   notified. Type `0` to stop; the alert clears with the next reading.
2. Flame / fire: shown as Unavailable. No flame sensor is fitted; the IR module is an object (proximity) sensor.
3. Cooking activity (experimental): hold an object in front of the IR sensor (blue LED blinks) for a few
   minutes; "Presence near the sensor only" appears, and "Possible cooking activity" only if the DHT22 also
   measures a rise of ≥ 1.5 °C within 5 minutes with gas below thresholds. Never shown while gas is elevated or
   alarming. The classification rules are unit-tested with injected readings (tests/unit/live-telemetry.test.ts).

## Behaviour when the link drops

The dashboard measures the age of the newest reading on the server clock. After max(10 s, 4 sample intervals)
without a reading it shows "Monitoring unavailable", keeps the last values labelled "Last reported value", and
shows every LED, the IR sensor and the buzzer as UNKNOWN. Charts draw only stored samples and break the line where
no data arrived. The bridge keeps up to 240 readings (10 minutes) while the app is unreachable and uploads them
in order when it returns; DEVICE_OFFLINE alerts follow the existing offline sweep.

## Limitations

- MQ-6 and MQ-2 cannot distinguish leaked LPG from unburned cooking gas; any gas alarm is treated as a possible
  leak. Thresholds are experimental (baseline + 30%), not calibrated in ppm.
- No flame sensor: fire detection is unavailable. The IR sensor only reports a nearby object.
- "Cooking activity" is a heuristic (presence + temperature rise) and is labelled experimental.
- MQ module analogue outputs can exceed 3.3 V; fit a divider before relying on high readings (ESP32_INTEGRATION.md).
- Sample times come from the laptop clock when each line arrives (USB latency is milliseconds).
- The firmware's baseline is lost when the ESP32 restarts (power cycle, upload, some USB reconnects); press `B`
  again. The bridge announces a new boot.
- Windows only (the COM port is opened through Windows PowerShell / .NET, no native npm module).
