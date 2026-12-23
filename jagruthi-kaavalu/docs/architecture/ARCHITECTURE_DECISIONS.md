# Architecture decision log

Each entry: decision, why, and what was rejected.

1. Single Next.js app, no microservices. A modular monolith covers UI, API and device endpoints with one deployment. Rejected: separate Express API (second host, second cost).
2. Plain `postgres` driver + RLS instead of supabase-js for data. The server sets `request.jwt.claims` and `SET LOCAL ROLE authenticated` per transaction, so the identical schema and policies run on local Postgres and Supabase (session pooler). Rejected: service-role queries with app-side filtering (frontend/app filtering is not isolation).
3. Two auth modes. `AUTH_MODE=local` (scrypt passwords, signed HttpOnly cookie, local mailbox) runs with zero external services for demos and tests. `AUTH_MODE=supabase` uses Supabase Auth with Google OAuth. Supabase mode is implemented but not verified live (no credentials here).
4. Invitations are hashed tokens bound to an email and verified identity. Supabase's default SMTP only delivers to project team members, so the admin always gets a shareable link; email is a convenience, never the security boundary.
5. Pending invitations reserve a slot. `members + pending < 4` is checked under a household row lock; a trigger also blocks a fifth `household_members` row from any path.
6. One account belongs to one household (`unique(user_id)`). Simpler mental model for families; documented limitation.
7. Device auth is `Bearer <uuid>.<secret>`, secret stored as SHA-256. The UUID alone is not a secret. Secrets rotate; unpairing revokes them.
8. Pairing codes are 8 characters from an unambiguous alphabet, hashed, single-use, expiring (24 h for provisioning labels, 10 min when requested by the device), with 5 failed attempts per 15 min per user.
9. Shut-off idempotency: a partial unique index allows one open SHUT_OFF per device; `request_shutoff` returns the existing open command for any caller. Forward-only state machine enforced by trigger.
10. No position feedback exists, so "executed" never becomes "isolated". The UI says "Shut-off command executed. Physical isolation not verified."
11. Physical valve stays simulated. Firmware holds GPIO26 LOW; the server rejects any ack with `valve_mode = physical` unless `devices.valve_hardware_validated` is true, and there is deliberately no UI to set that flag (SQL only, after a documented hardware test).
12. Normally closed valve stays closed after power returns (`REQUIRE_RESTORE_AFTER_BOOT`). A NC solenoid re-energised on boot would silently reopen gas after an outage; restoration needs a person at the device (5 s button hold, refused while a warning is active).
13. No remote reopening and no automatic reopening, in any role.
14. The 60 s local auto-isolation countdown exists only in the simulator and the firmware's virtual valve, per the brief.
15. Warnings latch until both sensors read normal; invalid readings neither count toward nor reset the 3-sample rule; upper-rail saturation counts as abnormal (a large leak can rail the ADC); lower rail and stuck values are faults.
16. Offline detection without a paid scheduler: status is derived at read time from `last_seen_at`; `DEVICE_OFFLINE` alerts are opened lazily or by `/api/cron/offline-check`, which a free GitHub Actions schedule can call.
17. ML runs locally; only results are stored. No inference hosting cost, and ML cannot affect protection.
18. TanStack Query and Zustand not added. One custom poll hook and one context covered the need; fewer dependencies.
19. Driver.js (MIT, checked in node_modules/driver.js/package.json) for tours. Shepherd.js was not chosen because its licensing for non-personal use has changed in recent releases and would need checking; Driver.js has no such question.
20. Colour tokens adjusted for WCAG AA (amber `#8F540F`, secondary text `#5C5E55`).
21. Rejected-action auditing happens in the API layer, because audit rows written inside a failing SQL function roll back with it (found by an integration test).
22. Simulation runs reset their virtual device on completion or after 5 minutes without ticks, so a finished or abandoned practice run never leaves a simulated emergency on screen (found while taking screenshots).

## Improvement ideas (section 29)

Accepted: larger emergency controls (64 px shut-off on the alert screen), large-text mode, practice missions, freshness and last-contact on Home, connection status, QR-ready pairing codes, dataset quality score per session, offline PWA shell showing safety steps, explicit empty/loading/error states, low-bandwidth polling that pauses when the tab is hidden, free-tier database meter on the engineer overview.

Rejected for now: daily/weekly summary emails (needs a verified free SMTP provider), text-to-speech (cannot test Kannada/Hindi voices reliably here), explainable anomaly attribution per feature (adds complexity without labelled data to validate it), QR code camera scanning (code entry works on every phone; QR rendering can be added on the label printout).
