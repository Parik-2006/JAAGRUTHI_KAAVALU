# API documentation

All responses: `{"ok": true, "data": …}` or `{"ok": false, "error": {"code": "HOUSEHOLD_FULL", "issues"?: […]}}`. Validation failures return 422 with field paths, never raw server errors. Browser calls need the session cookie and a same-origin `Origin`.

## Auth and profile

| Method & path | Who | Body / query | Notes |
|---|---|---|---|
| POST /api/auth/register | anyone | `{email, password, name, locale}` | local mode; same answer for existing emails |
| POST /api/auth/login | anyone | `{email, password}` | 401 INVALID_CREDENTIALS, 429 ACCOUNT_LOCKED |
| POST /api/auth/logout | user | | |
| POST /api/auth/verify | anyone | `{token}` | single use |
| POST /api/auth/resend | user | | 3 per 15 min |
| POST /api/auth/forgot | anyone | `{email}` | always 200 |
| POST /api/auth/reset | anyone | `{token, password}` | single use |
| GET /auth/callback | Supabase | `?code&next` | OAuth / email link exchange |
| GET, PATCH /api/me | user (PATCH locale also before login) | `{displayName?, locale?, largeText?, reducedMotion?, notifyPush?}` | |
| POST, DELETE /api/me/tutorials | user | `{tour, step, completed}` | DELETE resets all |
| POST, DELETE /api/me/push | user | Web Push subscription JSON | |

## Household

| Method & path | Who | Body |
|---|---|---|
| POST /api/household | verified user without household | `{name}` |
| GET /api/household/status | member | live status for Home and the emergency overlay |
| GET /api/household/alerts | member | active and previous alerts |
| GET /api/household/analytics | admin | `?range=hour|today|week` |
| POST /api/household/invitations | admin | `{email}` → `{link, emailDelivered, channel}` |
| DELETE /api/household/invitations/:id | admin | |
| POST /api/invitations/accept | verified user | `{token}` |
| DELETE /api/household/members/:id | admin | |
| POST /api/household/members/:id/transfer | admin | |
| POST /api/household/leave | member | admin gets 409 TRANSFER_REQUIRED unless alone |
| POST /api/household/devices/pair | admin | `{code}` |
| POST /api/household/devices/virtual | admin | |
| PATCH, DELETE /api/household/devices/:id | admin | `{name}` / unpair (revokes credential) |
| POST /api/household/consent | admin | `{consent}` research permission |
| POST /api/alerts/:id/ack | member | acknowledgement never cancels protection |
| POST /api/commands/shutoff | member | `{deviceId, idempotencyKey, alertId?}` |

Example:
```http
POST /api/commands/shutoff
{"deviceId":"ff59…","idempotencyKey":"web-3f2a…","alertId":"9c1e…"}

200 {"ok":true,"data":{"id":"35222a89-…","status":"QUEUED","isSimulation":true,"expiresAt":"2026-11-29T09:09:17Z"}}
```
A second call with any key while that command is open returns the same `id`.

## Simulation

| Method & path | Who | Body |
|---|---|---|
| POST /api/simulation | member (practice, 4 missions) or system admin (synthetic/replay on lab device) | `{scenario, mode, seed?, speed?, deviceId?, replay?[]}` |
| POST /api/simulation/:id/tick | session owner side | `{steps: 1-20}` |
| POST /api/simulation/:id/control | | `{action: pause|resume|stop|reset|speed, speed?}` |
| POST /api/simulation/:id/custom | system admin | `{custom: {mq6?, mq2?, temperature?, humidity?, ir?} | null}` |
| GET /api/simulation/:id | | `?since=step` snapshot with readings and events |

## Device (ESP32)

Header: `Authorization: Bearer <device-uuid>.<secret>`. 120 requests/min per device.

| Method & path | Body | Response |
|---|---|---|
| POST /api/device/telemetry | batch, up to 120 readings (schema in `src/lib/schemas/device.ts`) | `{inserted, duplicates, gaps, paired, commands:[{id, type, nonce, expires_at}]}` |
| POST /api/device/events | `{boot_id, uptime_ms, event, software_simulation, detail?}` | immediate path for warnings, faults, local actions |
| GET /api/device/commands | | pending commands (marks DELIVERED) |
| POST /api/device/commands/ack | `{command_id, nonce, result, relay_state, valve_mode, reason?}` | `{accepted, reason?}`; rejects wrong nonce, replays, simulation mismatch and `valve_mode: physical` on unvalidated hardware |
| POST /api/device/pairing-code | | `{code, expiresInSeconds: 600}` for an unpaired device |

Telemetry example:
```json
{"boot_id":"a1b2c3d4e5f6a7b8","firmware_version":"1.1.0","uptime_ms":61000,"rssi_dbm":-61,
 "sample_interval_ms":2500,"warming_up":false,"local_warning":false,"software_simulation":false,
 "baselines":{"mq6":239,"mq2":775},"thresholds":{"mq6":339,"mq2":1007},
 "valve":{"reported":"open","mode":"simulated"},
 "readings":[{"seq":24,"uptime_ms":60000,"ts":1764406800000,"mq6":237,"mq2":747,"t":27.1,"h":44.6,"ir":false,
   "mq6_valid":true,"mq2_valid":true,"dht_valid":true,"leds":{"r":false,"g":true,"b":true},"buzzer":null,"relay":null,"status":"NORMAL"}]}
```
Timestamps: `ts` is used only if it is within 24 h back / 2 min ahead and agrees with uptime within 5 min; otherwise the server derives time from `uptime_ms` and flags `clock_suspect` or `time_from_uptime`.

## System admin

| Method & path | Purpose |
|---|---|
| GET, POST /api/system/devices | diagnostics; provision `{name}` → `{deviceId, serial, secret, pairingCode}` |
| POST /api/system/devices/:id/rotate | new secret |
| GET /api/system/telemetry | `?deviceId&minutes&analysis=0|1` |
| POST /api/system/sessions | start research session (requires household research consent) |
| POST /api/system/sessions/:id | `{action: stop|label, …}` |
| GET /api/system/sessions/:id/export | anonymised CSV (formula-injection safe) |
| POST /api/system/retention | run 30-day retention |
| GET /api/cron/offline-check | `Authorization: Bearer $CRON_SECRET` |
