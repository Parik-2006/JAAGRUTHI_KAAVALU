# Final software security audit (Phase 5.1, SW-27 / SW-29)

Scope: the final Phase 5.1 code on `feature/phase-5-1-final-software-completion`. This audit combines code review in Phase 5.1, the security test suites and the findings carried over from earlier phases. It is a self-audit by the implementer, **not** an independent penetration test.

## 1. Findings fixed in Phase 5.1

| # | Finding | Severity | Fix | Test |
|---|---|---|---|---|
| S1 | A household database closed to connections (SQLSTATE 55000) escaped the tenant router as a raw `PostgresError` whose message names the database (`jk_t_…`), instead of 503 `TENANT_UNAVAILABLE`. The router used a narrower list of connection errors than the pool manager. | Medium (information disclosure in error path; wrong failure state) | router uses the pool manager's classifier, which also covers 55000, 53300, 57P02 and the 08 class (`37159fc`) | `database-mode.test.ts` concurrent-burst test; `tenancy-config.test.ts` classifier test |
| S2 | No Content-Security-Policy. | Medium (defence in depth against XSS and framing) | CSP on every response: `default-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`; no `unsafe-eval` in production (`12c1c5e`) | `auth-hardening.spec.ts`: header contents, and a sweep of public, member, administrator and print pages recording any `securitypolicyviolation` (none) |
| S3 | Zod's runtime eval probe (`new Function`) would trip the new CSP in the browser. | Low | Zod `jitless` mode in `src/lib/schemas/forms.ts` | same sweep |
| S4 | Targeted sign-in lockout: anyone knowing an email could keep that account locked by failing its password (Phase 2 risk). | Medium (availability) | OWASP "device cookie": a browser that signed in successfully gets a signed `jk_known_device` cookie (httpOnly, path `/api/auth`, no email inside) and its own failure bucket (`5000d51`) | `services.test.ts` known-device test; `auth-hardening.spec.ts` cookie properties |
| S5 | Household pages in database mode raised an unhandled server exception (onboarding) or HTTP 500 (print report) while the household database was not ready or needed an upgrade. | Low (availability / honesty) | `HouseholdDataState` in `/app` layout, onboarding, print layout and page (`5000d51`, `93be5cf`) | `tests/e2e-tenancy/database-mode.spec.ts` (12 pages + print in the upgrade state) |
| S6 | Under load in database mode, a household request was refused at once with `TENANT_POOL_SATURATED` when all 16 cached pools were busy (9 of 25 in the Phase 4.5 benchmark). Two races could also evict a just-created pool or exceed the pool cap. | Medium (availability) | bounded wait for a free pool (5 s), then 503 with Retry-After; synchronous slot reservation and reference counting; the connection limits are unchanged | `tenant-pools.test.ts`; concurrency benchmark (master report §39) |
| S7 | A connected physical device with no recent valid gas reading could show "Monitoring active". | High (safety honesty, not access control) | status also requires a recent valid gas reading | `status.test.ts`, phase5 stale-reading test |
| S8 | `/api/cron/offline-check` was guarded but had no test showing that it fails closed. | Low | none needed: the code already refuses without `CRON_SECRET`; a test was added | phase4-system "the scheduled offline-check route refuses callers…" |

## 2. Controls verified on the final code

| Area | Control | Evidence |
|---|---|---|
| Authentication | scrypt password hashes; hashed session ids, verification and reset tokens; generic responses (no account enumeration); per-email and per-source limits (`TRUST_PROXY` only behind a trusted proxy); known-device bucket | `auth-hardening.spec.ts`, `services.test.ts` |
| Sessions | server-side, revocable; revoked on logout, password change, member removal; `httpOnly`, `SameSite=Lax`, `Secure` in production | household-security "removed member loses access … immediately", "changing the password signs out other sessions" |
| CSRF | mutating API requests with an `Origin` header must be same-origin (`api.ts sameOrigin`); cookies are `SameSite=Lax`. Requests without `Origin` (devices, curl) carry no session cookie from a cross-site browser context and use bearer device auth | `api.ts`; auth-hardening |
| Open redirects | `safeNext` server- and client-side, including backslash tricks | auth-hardening |
| Authorization | page, route, service and SQL layers; route-guard test enumerates every API route; system admin role read from the database | `route-guards.test.ts`, `household-security.spec.ts`, `phase4-system.spec.ts` |
| Cross-household access | id substitution, member escalation, device/human identity mix-ups, other device's commands | household-security (5 tests) |
| Tenant isolation | per-household logins with CONNECT only to their own database; no PUBLIC CONNECT; identity CHECK; router membership check; no shared-database fallback; fail closed | `isolation.test.ts` (15), `database-mode.test.ts` (15), e2e-tenancy test 2 |
| Database privilege | restricted runtime login; non-superuser owner for definer functions; provisioner without superuser or BYPASSRLS; `jk_service` loses shared household tables in database mode | `phase4-roles.test.ts`, `isolation.test.ts` |
| Credentials at rest | household passwords AES-256-GCM encrypted with an external key ring; rotation and re-wrap | `credentials.test.ts` |
| Input validation | every route that accepts a body validates it with a Zod schema through the shared `route()` wrapper; body-less routes take only path parameters; early body-size rejection | route-guard and route tests |
| Output | user-controlled names render as inert text | phase4-system "user-controlled names render as inert text" |
| CSV export | private (`no-store`), household-scoped, formula-injection safe, bounded, audited | phase3-analytics, phase4-system CSV tests |
| Push (SSRF) | subscription endpoints must be on an allow-list of browser push hosts; others are never contacted | `phase5-safety.test.ts` "disallowed endpoints are never contacted" |
| Push (VAPID) | requests are signed with the server's VAPID key and the payload is encrypted for the subscribed browser only; checked with a generated key pair against a local stand-in, no external service | `vapid-local.test.ts` |
| Scheduled route | `/api/cron/offline-check` needs the `CRON_SECRET` bearer, compared in constant time; refuses everything when the secret is unset | `route-guards.test.ts`, phase4-system |
| Headers | CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`; `no-referrer` + `no-store` on invitation and auth-token pages | auth-hardening |
| Secrets | `.env.local`, `.env.db-roles.local`, `firmware/.../secrets.h` ignored; CLI never prints passwords, keys or connection strings; backup manifests contain no secrets | `.gitignore`; backup test; repository scan below |
| Test logins | enabled only during test runs; disabled (`NOLOGIN PASSWORD NULL`) by teardown | read-only check after the final runs (master report §46) |

## 3. Dependency audit (SW-29)

`npm audit` and `npm audit --omit=dev` on the final code: **0 vulnerabilities** (8 December 2026). No dependency was added or upgraded in Phase 5.1. All runtime dependencies are open source and free; no paid service is required (`docs/setup/FREE_TIER_AND_COST_AUDIT.md`).

## 4. Repository secret scan

Checked on the final tree: no `.env*` file other than `.env.example` is tracked; no private key blocks; the only password in tracked files is the documented local demonstration password `kaavalu2026` (seed and tests), which must never be reused. VAPID keys, tenant key rings and generated role passwords exist only in untracked local files.

## 5. Remaining risks (accepted or owner decisions)

| Risk | Status |
|---|---|
| `jk_dev` still runs as the `postgres` superuser, with PUBLIC CONNECT and 27 superuser-owned definer functions | owner action: adoption runbook Parts B–C; rehearsed on a copy on 8 December 2026 (27 → 0 superuser-owned functions, PUBLIC CONNECT revoked), see `JK_DEV_ADOPTION_PLAN_AND_REHEARSAL.md` |
| CSP allows inline scripts (Next.js bootstrap) | a per-request nonce would remove `'unsafe-inline'`; not done (documented) |
| No multi-factor authentication for administrators | not implemented |
| One PostgreSQL server; the web process holds the tenant key ring; the provisioner's CREATEROLE is powerful | architectural (Phase 4.5 §79) |
| Rate limits are per process window, not a DoS defence | documented |
| Supabase-hosted grant defaults not re-checked | Supabase not used |
| No independent security review or penetration test | owner decision |
