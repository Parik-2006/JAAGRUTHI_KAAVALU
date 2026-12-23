# Testing report

Run on 29 November 2026 in a Linux workspace: Node 22.23, PostgreSQL 16.15 (local server), Python 3.13, Chrome via Playwright. These are the actual results of the final run.

| Check | Command | Result |
|---|---|---|
| ESLint (next/core-web-vitals, next/typescript) | `npm run lint` | pass, 0 warnings |
| TypeScript strict | `npm run typecheck` | pass |
| Unit + DB integration + service integration | `npm test` | 7 files, 75 tests, all pass |
| Python ML | `npm run test:py` | 6 passed |
| Firmware detection parity (host g++) | `npm run test:fw` | all checks passed |
| Production build | `npm run build` | pass (shared JS 102 kB) |
| Browser end-to-end (Chrome, Pixel 7 viewport) | `npm run test:e2e` | 7 passed |

## What the suites cover

Unit (45): detection rules and edge cases (8), home status derivation incl. stale data, faults, executed-vs-verified (14), all 25 scenarios plus outage buffering, power loss, IR, replay CSV parsing (13), derived features (3), translation parity for kn/hi incl. placeholders and the 1906 helpline (7).

Database integration, real Postgres with RLS (18): cross-household reads and writes, role escalation and direct table writes, engineer visibility, member cap with 8 concurrent invitations and concurrent acceptance, duplicate/expired/revoked invitations, email binding, unverified email, replay, second household, removal, admin transfer and leave rules, pairing (single use, expiry, duplicate device, rate limit), concurrent shut-off convergence, forward-only transitions, expiry, simulation isolation triggers.

Service integration (12): session and verification helpers, tampered cookie, lockout, email verification and reset tokens, full device protocol (provision → pair → authenticate → batch with duplicate and gap → warning → shut-off → delivery → nonce, physical-valve and simulation-mismatch rejection → ack → replayed ack rejected → "isolation unverified"), credential revocation on unpair, offline sweep, practice simulation with local isolation and no real readings, lab-only scenarios, REPLAY labelling, duplicate command, valve failure → FAILED, expiry → EXPIRED, abandoned-run cleanup, immediate effect of member removal.

End-to-end (7): welcome page in all three languages without sideways scroll; full new-household onboarding through the local mailbox, virtual device, invitation link and first-visit tour; practice emergency with overlay, no "No" button, shut-off, simulated execution, acknowledgement and history entry; member blocked from management and engineer console, Hindi help page fits a phone, `tel:1906`; family capacity 4/4 disables invites; engineer console pages and lab simulation, no household names shown; device HTTP API (schema rejection, wrong secret 401, pairing, batch insert, duplicate detection, command poll).

## Defects found by testing and fixed

1. Audit rows for rejected actions were written inside SQL functions that then raised, so they rolled back (DB test). Moved to the API layer.
2. The session loader read `auth.users` as `authenticated`, which has no access (HTTP smoke test; would also fail on Supabase). Replaced with `my_email_verified()`.
3. SQL alias `day` without `AS` broke event analytics (smoke test).
4. Local isolation countdown was one sample short (unit test).
5. A completed or abandoned practice run left its simulated alert active, keeping the emergency overlay up (found while taking screenshots). Runs now reset on completion and after 5 minutes without ticks; covered by a new test.
6. Emergency shut-off button kept pulsing after execution (screenshot review).

## Edge cases (section 25) and outcome

| Area | Case | Outcome |
|---|---|---|
| Auth | invalid credentials, lockout, unverified email, tampered/expired session, reused verify/reset tokens | tested, pass |
| Auth | Google cancellation, duplicate Google account | not tested (Supabase mode not live) |
| Household | duplicate invite, 4th member, concurrent invites, expired invite, wrong email, removed member, transfer, admin leaving | tested, pass |
| Hardware | offline device, disconnected/stuck/saturated sensor, DHT failure, duplicates, gaps, clock skew flags, power failure | tested in simulation and ingestion; real hardware not tested |
| Hardware | warm-up | implemented (firmware flag, status state); unit-tested in status only |
| Emergency | ignored/acknowledged alert, simultaneous and duplicate shut-off, expired/delayed command, missing ack (UNCONFIRMED), outage, closure unverified, unauthorised shut-off | tested, pass |
| Emergency | attempted reopening | no endpoint or UI exists; nothing to call |
| Simulation | virtual command to real device, virtual ack on real command, mixed data, pause, unexpected stop (abandoned), invalid custom values (Zod) | tested, pass |
| UI | small screen, long Kannada/Hindi strings, empty history/devices/models, emergency interrupting a tour | tested or visually checked; reduced motion implemented, not automated |
| UI | denied notifications | handled in UI and in scenario 15; not tested in a real browser permission prompt |

## Not verified

- Supabase Auth, Google OAuth and Supabase-hosted Postgres (no credentials in this environment).
- Web Push delivery to a real phone (VAPID keys generated; sending code path runs and logs "skipped / no subscription").
- ESP32 firmware compilation and flashing (toolchain download was not permitted here), relay, solenoid, buzzer, real LPG response.
- Screen-reader testing with TalkBack/VoiceOver; automated axe scan (not installed).
- Deployment to Vercel (not authorised).
