# Security and safety

## Safety position

This is an engineering student prototype, not a certified gas safety system. MQ readings are raw ADC counts, not PPM; thresholds are demonstration values; sensitivity, specificity and concentration have not been measured. The app says so on Home, Help and in the emergency flow.

## Safety design

| Hazard | Mitigation |
|---|---|
| Cloud, app or ML outage hides a leak | Detection, alarm and valve logic run on the ESP32 safety loop; networking is a separate task with timeouts and buffering. Simulated scenarios 12-14 and 22 test this. |
| App shows "safe" on stale data | Home derives status from freshness; stale, missing or invalid data shows Offline / Unavailable / Sensor problem, never "Monitoring active". The client also downgrades to Unavailable if it cannot reach the server. |
| User dismisses an emergency | No "No" button. Acknowledging does not resolve or cancel anything. Closing the overlay leaves a red banner. |
| Duplicate or conflicting shut-off requests | One open command per device (database), idempotency keys, forward-only state machine. |
| Replayed or forged acknowledgements | Per-command nonce, device bearer secret, state checks, simulation/physical mismatch rejected. |
| "Executed" mistaken for "gas is off" | No position sensor: UI shows "Shut-off command executed. Physical isolation not verified." |
| Remote reopening | Not implemented anywhere. No automatic reopening when readings normalise. Restoration needs a 5 s hold on the device button and is refused while a warning is active. |
| Power loss and return | Normally-closed valve closes on power loss; firmware starts with relay off and keeps the valve closed until local restoration. |
| Unvalidated relay activated | Firmware never drives GPIO26 HIGH while `VALVE_HARDWARE_VALIDATED` is false; server rejects `valve_mode: physical` acks unless the device is flagged validated (SQL only). |
| Simulation touches real hardware | Database triggers separate virtual and physical devices, data and commands. |
| Tutorial blocks an emergency | Tours are destroyed on emergency and never start over one; emergency controls are always reachable. |
| IR misread as occupancy | IR is logged as information only and never changes protection. |
| Unsafe testing | Docs and UI say never to release LPG; software simulation (serial `1`) is the test path. |

The 60 s local auto-isolation countdown exists only in simulation and in the firmware's virtual valve. Real automatic isolation timing needs a hazard analysis first.

## Security controls

- Tenant isolation in Postgres RLS, verified by integration tests for cross-household reads, writes, shut-off, acknowledgement, invitation, rename and unpair attempts.
- No table writes for `authenticated` except own name/locale, preferences and tutorial progress; all other changes via checked SECURITY DEFINER functions with `search_path` pinned.
- System admins: device-level data only; households appear as one-way hashes; no household shut-off, no household simulation, no role escalation path.
- Secrets: device secrets, invitation tokens, pairing codes, verification and reset tokens stored only as SHA-256; passwords scrypt in local mode (Supabase Auth in cloud mode). Device secret shown once.
- Sessions: HMAC-signed, HttpOnly, SameSite=Lax, Secure in production. Membership re-read from the database on every request.
- CSRF: same-origin check on every state-changing browser request (tested: cross-origin shut-off rejected with CSRF_REJECTED).
- Input validation with Zod on every route; parameterised SQL only (postgres tagged templates); React escaping for output; CSV export neutralises formula injection.
- Rate limits: login 30/10 min/IP plus 5-failure lockout, registration 10/h/IP, password reset 5/15 min, invites 20/h, pairing 5 failures/15 min, shut-off 30/min, device API 120/min, simulation ticks 240/min.
- Audit log for household, invitation, membership, device, command, simulation, consent and retention actions, plus rejected shut-off and invitation attempts (written outside the failing transaction).
- Research export requires household consent and contains no names, emails or household identifiers.
- Security headers set in `next.config.ts`. Environment secrets only in `.env.local` / hosting env, never in the repository (`.gitignore` covers `.env*`, firmware `secrets.h`, ML artifacts).

## Known gaps

- Supabase Auth mode and Google OAuth are implemented but not tested against a live project.
- No Content-Security-Policy header yet (Next inline scripts need nonces); add before production.
- Local mode has no session revocation list; logout clears the cookie, and membership checks still apply per request.
- Rate limiting by IP uses `x-forwarded-for`, which is only trustworthy behind a proxy that sets it.
- The fixed-window rate limiter writes to Postgres on every limited request; fine at prototype scale.
