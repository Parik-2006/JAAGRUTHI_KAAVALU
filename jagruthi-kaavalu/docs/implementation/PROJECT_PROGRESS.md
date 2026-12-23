# Project progress: requirement checklist

Legend: done = implemented and tested here; partial = implemented, part pending; pending = blocked or not started.

| § | Requirement | Status | Evidence / blocker |
|---|---|---|---|
| 1 | Roles, independent review, documented decisions | done | ARCHITECTURE_DECISIONS.md |
| 2 | ₹0 policy and audit | done | FREE_TIER_AND_COST_AUDIT.md (verified 29 Nov 2026) |
| 3 | Hardware context, pins unchanged, valve simulation only | done | firmware, ESP32_INTEGRATION.md |
| 4 | Sensor results used honestly, raw ADC not PPM | done | reference_seed.csv, UI copy, scenarios |
| 5 | Local detection independent of cloud | done (design), hardware pending | firmware task split; scenarios 12-14, 22 |
| 6 | Free stack | done | see audit; shadcn/TanStack/Zustand/Motion intentionally not added |
| 7 | Three role experiences | done | /app, /app/manage, /system; e2e |
| 8 | Multi-household isolation, caps, atomic | done | 18 DB tests |
| 9 | Auth, onboarding, invitations, pairing | partial | local mode done and tested; Google/Supabase pending credentials |
| 10 | Cream design system, AA, accessibility | done | tokens adjusted; screen-reader audit pending |
| 11 | Household user app (5 sections) | done | e2e + screenshots |
| 12 | Household admin app | done | family, device, analytics, activity |
| 13 | System admin dashboard | done | 9 pages; e2e |
| 14 | Game-style tours for every major page | done | 18 tours, replay, reset, emergency interrupts |
| 15 | en / kn / hi | done, review pending | parity tests; fluent-speaker review of emergency text required |
| 16 | Alert and shut-off flow | done (virtual) | e2e practice emergency |
| 17 | Command lifecycle and verification | done | service tests |
| 18 | Simulation lab, 25 scenarios, replay | done | unit + service + e2e |
| 19 | Database architecture | done | DATABASE_SCHEMA.md |
| 20 | Telemetry ingestion and retention | done | service + e2e device API |
| 21 | AIML module | done (simulated data) | 6 pytest; real ambient sessions pending hardware |
| 22 | Security | done, gaps listed | SECURITY_AND_SAFETY.md |
| 23 | API | done | API_DOCUMENTATION.md |
| 24 | Notifications | partial | in-app done; push code and keys done, real-device delivery untested |
| 25 | Edge cases | mostly done | TESTING_REPORT.md table |
| 26 | Roadmap | followed P0 → P2 | |
| 27 | Repository structure | done | see README |
| 28 | Documentation (15 files) | done | this folder |
| 29 | Improvement ideas evaluated | done | ARCHITECTURE_DECISIONS.md |
| 30 | Quality rules (lint, types, tests, build each phase) | done | TESTING_REPORT.md |
| 31 | Acceptance criteria | see below | |

## Section 31

- [x] Professional cream theme and responsive mobile-first UI
- [x] English, Kannada and Hindi support (native review of emergency text still required)
- [ ] Manual authentication and Google OAuth: manual done; Google implemented, not live-verified
- [x] Secure household registration, one administrator, maximum three regular users
- [x] Email-based invitation workflow (link always available; email delivered by local mailbox; production SMTP not configured) and household isolation
- [x] Role-based access and three dashboards
- [x] Page-specific interactive tutorials across all roles
- [x] Virtual sensor simulation and recorded-data replay
- [x] Experimental warning logic and virtual emergency shut-off request
- [x] Command acknowledgement lifecycle and notification architecture
- [x] Historical data and graphs for administrators
- [x] ESP32 telemetry ingestion interface, research sessions and CSV export
- [x] Experimental AIML module with provenance and limitations
- [x] Real/simulation isolation, security and edge-case tests
- [x] Documentation; zero-cost deployment strategy documented (deployment itself not performed)

Pending hardware work, not claimed as done: buzzer repair, relay and solenoid integration, ESP32 compile/flash with this firmware, LPG sensitivity and calibration.

## Phase 2: household authentication and security (2026-11-29)

Branch `feature/phase-2-household-auth-security`. Full report: `docs/reports/JAAGRUTHI_KAAVALU_PHASE_2_IMPLEMENTATION_REPORT.md`.

**Done:**
- Server-side revocable sessions; re-authentication; password change; sign out other devices.
- Per-email sign-in limits with no lockout or enumeration; safe redirects.
- 3 family seats plus 1 administrator, enforced under concurrency.
- Administrator transfer by proposal and acceptance; invitation regenerate, revoke and expiry.
- Household archiving; append-only audit log.
- Management UI in en, kn and hi.
- Cross-household HTTP and database security tests.

**Outstanding:**
- Separate physical database per household (design only, in `docs/database/HOUSEHOLD_ISOLATION_AND_TENANCY.md`).
- Live Supabase and Google verification.
- MFA for privileged roles.
- Account deletion policy.
- A least-privilege production database role.
