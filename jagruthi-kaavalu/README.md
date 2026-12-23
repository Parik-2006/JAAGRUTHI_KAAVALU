Jaagruthi Kaavalu (ಜಾಗೃತಿ ಕಾವಲು)

One home. One safety system. One connected family.

Jaagruthi Kaavalu is an IoT LPG leak monitoring prototype with family alerts and a gas shut-off request path. It was built as a 5th-semester EL project in B.E. Computer Science and Engineering at RV College of Engineering, Bengaluru (SDG 9).

An ESP32 node reads two MQ gas sensors, a DHT22 temperature and humidity sensor and an IR sensor. It raises a local warning when the gas readings stay above a baseline-relative threshold. Telemetry goes over a USB serial bridge to a Next.js web app, which keeps a separate database for each household.

Academic prototype, not a certified gas safety device. MQ values are raw 12-bit ADC counts, not ppm or LPG concentration. The thresholds are demonstration values, not validated safety limits. The gas valve is simulated.

Photos

Bench setup for the gas test sessions, with the laptop serial monitor and a butane can beside the breadboards

Bench setup for the gas test sessions: the laptop serial monitor, the breadboards and a butane can.

Sensor breadboard and ESP32 development board, close up

Sensor breadboard and the ESP32 development board.

Side view of the breadboards and the ESP32

Side view of the sensor wiring and the ESP32.

DHT22 temperature and humidity sensor on the breadboard

DHT22 temperature and humidity sensor on the breadboard.

Status at a glance
Area	Status
MQ-6 and MQ-2 sensing with the baseline-relative threshold alarm	Implemented. Exercised in six lab sessions (S1 to S6).
DHT22, IR hand detection, LEDs, buzzer	Implemented and exercised on the bench.
Gas shut-off valve (relay and 12 V normally closed solenoid)	Relay pin defined in firmware. The valve is simulated in software and has not been validated on hardware.
Web app in English, ಕನ್ನಡ and हिन्दी, household roles, per-household databases	Implemented. Covered by local unit and end-to-end tests.
Machine learning anomaly detection	Future work. Not in the detection path.
Hardware

Pin assignments are taken from firmware/jagruthi_kaavalu/jagruthi_kaavalu.ino.

Component	ESP32 pin	Notes
MQ-6 analog output	GPIO34 (ADC1)	Raw 12-bit ADC counts
MQ-2 analog output	GPIO35 (ADC1)	Raw 12-bit ADC counts
DHT22 data	GPIO27	Temperature and humidity
IR sensor	GPIO14	Hand detection
Buzzer	GPIO25	Sounds during a warning
Red LED	GPIO33	Lit during a warning
Green LED	GPIO23	Status indicator
Blue LED	GPIO19	Blinks on IR detection
Relay (JQC3F-05VDC-C)	GPIO26	Drives the gas valve circuit
Reset button	GPIO32	Input

The valve is a 12 V, 1 A normally closed solenoid. Its wiring and the relay switching have not been validated on hardware.

Detection logic

Each MQ sensor has a baseline B, taken from a clean-air reading. Its threshold is:

T = B + max(100, floor(0.3 × B))

For example, an MQ-2 baseline of 1602 gives a threshold of 2082.

A sample is abnormal when a valid reading from either sensor is above its threshold.
A warning is raised after 3 consecutive abnormal samples, about 7.5 seconds at the 2.5-second sample interval.
The warning clears on the first sample where both sensors are back below their thresholds. It is not latched.
A reading at 4090 or above counts as abnormal. A reading of 5 or below, a value that stays the same for 12 samples, or a missing reading is flagged as a fault. Faults neither count toward a warning nor reset the streak.

The same rules are implemented in the firmware and the web app. npm run test:fw checks that the firmware matches the app's detection logic.

Data

The clean CSVs are in data/clean/. They hold 686 samples across six sessions and seven files. The extra file S3e holds 15 duplicate event rows and is not counted.

Session	Source	Samples	Notes
S1	Normal_Air	164	Clean air baseline. S1 to S3 form one continuous run at 2.5 s intervals.
S2	Lighter_Experiment	123	Lighter gas exposure. Includes an MQ-2 reading at 4093.
S3	IR_Hand	168	Hand IR detection.
S4	Lighter_Experiment_2	44	No timestamps.
S5	live_readings	91	Live run with two warning episodes.
S6	butane_test	96	Butane test with three warning episodes and one missing DHT22 reading.

Across the sessions, the Pearson correlation between MQ-6 and MQ-2 ranges from 0.44 (S4) to 0.99 (S6).

Software
Next.js, React, TypeScript and Tailwind CSS, delivered as a progressive web app in English, ಕನ್ನಡ and हिन्दी.
PostgreSQL, with one control-plane database and one database per household. Each household has an administrator and up to three members. Database roles are restricted, and row-level security is enabled.
Three roles: household administrator, family member and system administrator.
Telemetry arrives over a USB serial bridge from the ESP32.
The gas shut-off request is simulated in software.
Running locally

Requirements: Node.js 20 or newer and a local PostgreSQL server.

bash
npm ci
cp .env.example .env.local      # set SESSION_SECRET (openssl rand -hex 32)
createdb jk_dev
npm run db:reset                # migrations and seed data, for local databases only
npm run build && npm start      # http://localhost:3000

The seed creates demo accounts for local use. Change or remove them before any shared deployment.

For the firmware, copy firmware/jagruthi_kaavalu/secrets.example.h to a local secrets.h and fill in your own values. Do not commit secrets.h.

Tests
bash
npm run lint && npm run typecheck
npm test            # unit tests and Postgres integration tests
npm run test:e2e    # Playwright end-to-end tests
npm run test:fw     # firmware detection parity (g++)
Repository layout
app/            pages and API route handlers
components/     UI for households, management, the system console and charts
lib/domain/     detection, status, virtual device and feature logic
lib/server/     database, auth and services
messages/       en.json, kn.json, hi.json
simulation/     simulated scenarios
supabase/       SQL migrations
firmware/       ESP32 sketch and host test
scripts/        migrations, seed data and dataset export
tests/          unit, integration and end-to-end tests
docs/           specification, architecture, security, testing and progress notes

docs/PROJECT_PROGRESS.md lists what is done and what is still pending.

Limitations
Not a certified gas detector. The app does not report LPG concentration.
The MQ sensors are not calibrated against a reference gas.
The gas valve, relay switching and solenoid have not been validated on hardware.
The MQ supply voltage and ADC input protection still need to be checked against the sensor datasheets.
Machine learning is future work. The current alarm is a threshold rule with three consecutive abnormal samples.
Deployment is local only.
Team 88
Parikshith (1RV25CS416)
Pranav Kumar M (1RV24CS196)
Vivek (1RV24CY061)
Nandish K L (1RV25CI407)

Guide: Prof. Nithyashree G D