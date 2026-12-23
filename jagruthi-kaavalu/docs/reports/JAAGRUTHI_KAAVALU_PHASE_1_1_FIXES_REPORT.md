# Jagruthi Kaavalu: Phase 1.1 fixes report

**Branch:** `feature/phase-1-premium-ui-ux`, continuing Phase 1.
**Date:** 2026-11-29.
Nothing was pushed, merged or deployed. All tests used the isolated databases `jk_test` and `jk_e2e`; `jk_dev` (your account and household) was never read or written by any test or script.

## 1. Runtime error after login: root cause and fix

**Symptom (reported):** after submitting the login form, Next.js 15.5.29 in webpack dev mode showed `Runtime TypeError: frame.join is not a function`. The dashboard then loaded normally.

**Reproduction:**

- **Browser:** Chrome, driven by Playwright.
- **Server:** `next dev` against `jk_e2e`.
- **Accounts:** `ravi@jk.local` (English) and `admin@jk.local` (Kannada).

| Condition | Result |
|---|---|
| Warm dev server, 3 logins | 0 errors |
| Cold dev server (fresh compile of `/app` during the login redirect), 4 logins | **4/4 errors**: once `frame.join is not a function` (with your earlier production build still in `.next`), and 3 times `chunk.reason.enqueueModel is not a function` (empty `.next`) |
| Same cold condition after the fix | **0/3**. Later, 0 across every run of the dev-mode regression suite |
| **Control (a):** cold login with `router.replace(next)` only, no `refresh()` | **0/3** |
| **Control (b):** fixed login, then client-side bottom-nav taps to 5 not-yet-compiled routes | **0/10** navigations, 2 trials |
| Production server (`next start`) | Not reproducible |

**Full stack** (browser `pageerror`, first frames):

```
TypeError: frame.join is not a function
  at buildFakeCallStack   (react-server-dom-webpack-client.browser.development.js:2537)
  at resolveErrorDev      (…:2413)
  at getOutlinedModel     (…:1776)
  at parseModelString     (…:1978)
  …
  at initializeDebugChunk (…:1231)
  at processFullStringRow (…:2938)
```

**Diagnosis:**

- Both messages come from React's Flight (RSC) client while it processes **dev-only debug rows**: component stacks, error objects inside debug info, and outlined stack references such as `"stack":"$4a"`. I captured the RSC payloads to confirm.
- `LoginForm` called `router.replace(next)` and then immediately `router.refresh()`. That starts **two concurrent RSC requests** for the same route.
- When the first response is slow, as it is during a cold dev compile, the refresh aborts it while the client is still parsing its debug rows.
- The client then works with half-initialised chunks. The aborted chunk's `reason` is no longer a stream controller, which gives `enqueueModel is not a function`. An unresolved stack reference string is iterated as frames, which gives `"$".join(...)`, that is, **`frame.join is not a function`**.
- In production there are no debug rows, which is why the existing e2e suite (production server) never saw it.

The two controls isolate the trigger. `window.location.assign` changes two things at once: it removes the second request, and it avoids client-side RSC parsing of the login navigation. Controls (a) and (b) show that a *single* client-side RSC navigation during a cold compile is fine, both at login and on nav taps. Only the concurrent `replace` + `refresh` pair fails.

**Classification:** an **application bug**. The double navigation was present before Phase 1; Phase 1 kept the same login logic. It exposes a framework race that happens only in development mode with cold compiles.

**Ruled out:**

| Suspect | Finding |
|---|---|
| Stale service worker | It is never registered in development, and Phase 1 unregisters stale workers. |
| Stale webpack chunks | Reproduced from an empty `.next`. |
| Hydration mismatch | The stack is entirely inside Flight stream parsing, not hydration. |
| VS Code Mobile Preview | Same error in ordinary Chrome. |
| A tampered `next` install | The `node_modules/next` integrity hash matches the published 15.5.29 tarball. |

**Note on versions inside Next.js:** `next@15.5.29` bundles a dev RSC browser client stamped `19.2.0-canary-b8e10c8a-20260420`, while its server runtime and `react`/`react-dom` copies are `19.2.0-canary-0bdb9206-20250818`. This ships in the official package. The controlled experiment (0/3 with the fix versus 3/3 without, on the same versions) shows the double request is what triggers the error. No Next.js or React upgrade or downgrade was made.

**Fix (smallest reliable change):** every session or membership transition now performs **one full navigation** with `window.location.assign(...)` instead of `router.replace()` + `router.refresh()`. This also guarantees a fresh root layout, which matters because the user's language and preferences live in the root layout.

Transitions changed:

- login (`src/components/auth/AuthForms.tsx`)
- email verification (`src/components/auth/TokenForms.tsx`)
- logout and leave household (`src/components/household/ProfileClient.tsx`)
- accept invitation (`src/components/onboarding/AcceptInvite.tsx`)
- onboarding finish (`src/components/onboarding/Onboarding.tsx`)

Ordinary `router.refresh()` calls without a concurrent navigation were left unchanged.

**Regression test:** `tests/e2e/auth-runtime.spec.ts` fails on any browser `pageerror` or `console.error`.

- It runs in production (`npm run test:e2e`) **and** in a cold development server (`npm run test:e2e:dev`).
- `playwright.dev.config.ts` builds into its own `.next-e2e-dev` folder through a new optional `NEXT_DIST_DIR`, so your `.next` is never touched.
- After login it reaches the other household pages by **tapping the bottom navigation** (client-side navigation, as in the preview), not by direct URL loads.
- **Verified that the test catches the bug:** with the old two-call code restored temporarily, it failed with `pageerror: chunk.reason.enqueueModel is not a function`. With the fix, it passes.

**Clearing caches:** I cleared only the generated `.next` folders, and only while no dev server was running. Your own `npm run dev` was not running during this phase.

**VS Code Mobile Preview:** I can't drive the extension from this environment. The error was reproduced and fixed in ordinary Chrome; the extension renders through Chromium and runs the same code path. Please confirm in the extension after restarting `npm run dev`.

## 2. Other defects found and fixed during verification

| Defect | Cause | Fix |
|---|---|---|
| **Offline fallback was broken**: offline, the app showed "Application error" instead of the leak safety steps (pre-existing) | The service worker cached only the `/offline` HTML. Its JavaScript chunks were not cached, so it could not hydrate offline. | The `public/sw.js` install step now precaches every `/_next/static` script and stylesheet the offline page references. Cache bumped to `jk-shell-v3`. Verified offline in Chrome. |
| **Gas supply showed "Supply on (as reported)" with "Last updated: Never"** | `create_virtual_device()` inserts `valve_reported = 'open'` as a default, and the UI presented it as a report. | New pure function `src/lib/domain/valve.ts` (8 unit tests). States: *no report yet* / *not installed* / *last reported* / *stale (may be out of date)* / *simulated*. Nothing is ever shown as physically confirmed, because there is no position sensor. Used on Home and in the emergency overlay. Migrations and data unchanged. |
| Server error `Cannot read properties of null (reading 'id')` when a signed-out user opened an `/app/*` URL (pre-existing) | App Router renders layout and page concurrently, and pages used `(await getCurrentUser())!`. | `requirePageUser()` redirects to login (20 pages). `requireSystemPageUser()` (9 console pages) also removes the server-logged `FORBIDDEN` when a member opens `/system`. Layout and service authorization are unchanged. |
| Thick blue outline after selecting a nav item | 3 px outline in the info-blue colour, and the outline also applied to pointer focus | 2 px **brand-green** ring for keyboard focus only (`:focus:not(:focus-visible) { outline: none }`); inset ring inside bottom-navigation pills. Keyboard focus is verified visible (2 px solid). |
| axe: label-content-name mismatch on helpline cards (WCAG 2.5.3) | `aria-label` "Call 1906 — …" did not match the visible text | Override removed; the visible text is the accessible name. |
| axe: invalid `<dl>` structure on Profile | Extra wrapper `div` around `dt`/`dd` | Restructured. |
| Kannada at 320 px: emergency-panel button truncated | Two columns too narrow | Buttons stack below 400 px. |

## 3. UI changes (Tasks 2, 4, 6, 7, 8, 9)

- **Welcome (Task 2):**
  - On phones the order is now brand → language and **Get started** → features. The logo is smaller on phones (112 px) and spacing is tighter.
  - Login, join-household guidance, tagline and disclaimer are kept.
  - **Verified:** "Get started" is fully inside the first screen at 320×640, 360, 375, 390, 393, 414 and 430 px widths.
- **Header (Task 4):**
  - Logo is 46 px, rendered from the 256 px asset for sharpness; header height is unchanged.
  - The product name may wrap to two lines, so there is no truncation at 320 px.
  - The household name is no longer repeated in the household header; it stays as the Home heading.
  - Manage household is a soft icon button with `aria-label` and a tooltip (`title`); a text label appears from 640 px.
  - The language selector is kept. Role gating is unchanged.
- **Emergency (Task 6):**
  - The Home emergency panel now has **Call 1906** and **Do this now** (the leak steps) next to the shut-off button.
  - Safety & Help has a **1906** call button in the red header band at the top.
  - No confirmation steps were added, and the shut-off logic is unchanged.
  - **Emergency guidance text was not modified**, so no new external verification was required. The existing source note (Ministry of Petroleum and Natural Gas consumer guidance and the 1906 helpline) is kept.
  - No physical hardware was operated; emergency flows ran only against the virtual device.
- **Bottom navigation (Task 7):**
  - Focus behaviour fixed as above.
  - Kannada and Hindi labels use a slightly smaller size and balanced wrapping. Automated check: no clipped labels at 320 and 390 px.
  - Safe-area padding kept. Automated check: the navigation never covers the last content on any household page at any tested width.
- **Scrollbars (Task 8):**
  - The vertical scrollbar in the preview is the browser's, from Chromium's classic desktop scrollbars in a non-touch webview. It is not an application element.
  - Application-controlled scrolling: the tab strip uses a thin themed scrollbar and `overscroll-behavior` containment, and the page scrollbar is tinted with the theme.
  - Automated check: **no horizontal overflow on any page at any of 12 viewports**. Scrolling was not disabled anywhere.
- **Empty states (Task 9):** Alerts and History use a compact inline empty state with an explanation and a real next action ("History", "Last 30 days"). No fake data was added.

## 4. Authentication verification (Task 3)

All checks below ran in local auth mode, in production **and** in cold development mode, with no browser runtime errors:

| Check | Result |
|---|---|
| Existing account login, repeated login and logout (3 cycles, 2 accounts, 2 languages) | Pass |
| New registration → local mailbox → verification → onboarding | Pass (also in `flows.spec.ts`) |
| Check-email screen says the link is in the **local mailbox**, not that an internet email was sent | Pass |
| Incorrect password: inline error, stays on login | Pass |
| Password visibility toggle (show and hide, `aria-pressed`) | Pass |
| Forgot password → reset link → new password; old password rejected, new one works | Pass |
| Invalid or expired verification link | Pass ("This link is invalid or has expired.") |
| Duplicate registration: same screen as a new account; only the owner receives a "sign-in attempt" notice with no link | Pass (anti-enumeration preserved) |
| Repeated submission (double-click) | Pass |
| Session persists across reload | Pass |
| Protected page while signed out redirects to login; `?next=/app/help` honoured; off-site `//evil.example` ignored | Pass |
| Logout | Pass |

## 5. Verification results (Task 10 and Task 12)

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | Pass, 0 warnings |
| Typecheck | `npm run typecheck` | Pass |
| Unit and integration (Postgres, `jk_test`) | `npm test` | **83/83** (8 files; includes 8 new valve tests) |
| Production build | `npm run build` | Succeeds |
| End-to-end, production server | `npm run test:e2e` | **24/24**, with no server-side errors in the log |
| End-to-end, cold development server, including bottom-nav taps | `npm run test:e2e:dev` | **5/5**, with no browser or server errors |
| Administrator header at 320 px (Kannada, extra Manage action) | in `test:e2e` | No overflow; header actions inside the viewport |
| Accessibility: axe-core, WCAG 2.0/2.1/2.2 A and AA, 14 pages (6 public, 8 household and admin, admin account) | in `test:e2e` | **0 violations** after the fixes in §2 |
| Responsive: 320, 360, 375, 390, 393, 414, 430, 768, 1024, 1440, plus landscape 844×390 and 667×375 | in `test:e2e` | No horizontal overflow, and the navigation never covers content, on welcome, login and 5 household pages |
| Kannada and Hindi navigation at 320 and 390 px | in `test:e2e` | No overflow, no clipped labels |
| Larger text preference (360 px) | in `test:e2e` | `html.large-text` applied, root font larger than 17 px, no overflow |
| Reduced motion | in `test:e2e` | Entrance animation duration below 0.01 s |
| Guided tour at 320 and 390 px | in `test:e2e` | Popover fully inside the viewport, steps advance, tap outside closes, a seen tour does not return. Stable 3/3 |
| Focus behaviour | in `test:e2e` | No ring after pointer selection; 2 px solid ring for keyboard |
| PWA manifest | in `test:e2e` | `standalone`, `start_url /app`, theme and background `#F5F0E4`; 4 icons reachable as PNGs whose real dimensions match the declared sizes, including `any` and `maskable`; Apple touch icon and favicon reachable |
| Offline fallback (Chrome, service worker) | in `test:e2e` | Offline navigation shows the leak steps and the 1906 link; no "Application error" |
| Firmware detection test | `npm run test:fw` | Pass on Windows. Now a cross-platform Node runner (`scripts/test-firmware.mjs`) |
| ML pipeline | `npm run test:py` | **6/6**, in an isolated `ml/.venv` (Python 3.12; numpy, pandas, scikit-learn, joblib, pytest), which is gitignored. Now a cross-platform runner (`scripts/test-python.mjs`) |
| Design-token contrast | `python scripts/contrast.py` | 33/33 |
| Dependency audit | `npm audit` | 0 vulnerabilities |

## 6. Screenshots

All screenshots use the seeded **demo** accounts on `jk_e2e` ("Rao family" sample data). No personal accounts, passwords, invitation tokens or device secrets appear in them.

- **Before (end of Phase 1):** `docs/reports/screenshots/after/` (for example `phone-welcome.png`, `phone-app.png`, `small-app.png`).
- **After (Phase 1.1):** `docs/reports/screenshots/phase-1-1/`:
  - Welcome: `welcome-320`, `welcome-390`, `welcome-landscape-844`, `welcome-1440`
  - Home at several widths: `app-320`, `app-390`, `app-768`, `app-1440`, `app-landscape-844`
  - Home in other languages and with larger text: `app-kn-320`, `app-hi-320`, `app-large-text-360`
  - Other household pages: `app_alerts-390`, `app_history-390`, `app_help-390`, `app_profile-390`
  - Tours: `tour-320`, `tour-390`
  - Administrator header in Kannada: `admin-kn-320`
  - Offline page: `offline-390`

Regenerate them with `SHOTS=1 npm run test:e2e`.

## 7. Files changed in Phase 1.1

**Application:**

- `src/components/auth/AuthForms.tsx`, `src/components/auth/TokenForms.tsx`, `src/components/household/ProfileClient.tsx`, `src/components/onboarding/AcceptInvite.tsx`, `src/components/onboarding/Onboarding.tsx` (single navigation)
- `src/lib/server/auth.ts` (`requirePageUser`, `requireSystemPageUser`)
- 20 page files under `src/app/app/**` and `src/app/system/**` (use those helpers)
- `src/lib/domain/valve.ts` (new)
- `src/components/household/HomeView.tsx`, `src/components/EmergencyOverlay.tsx` (valve view, emergency shortcuts)
- `src/app/page.tsx` (welcome)
- `src/components/AppHeader.tsx`, `src/components/branding/AppBrand.tsx`, `src/components/branding/BrandLogo.tsx` (header)
- `src/components/AppNav.tsx`, `src/app/globals.css`, `src/styles/tokens.css` (focus, navigation labels, scrollbars)
- `src/components/Tabs.tsx`
- `src/components/ui/EmptyState.tsx`, `src/components/household/AlertsView.tsx`, `src/app/app/history/page.tsx` (empty states)
- `src/app/app/help/page.tsx` (1906 in the header band, accessible names)
- `src/app/app/profile/page.tsx` (`dl` structure)
- `src/messages/{en,kn,hi}.json`: 3 new keys (`gas.noReport`, `gas.noReportBody`, `gas.stale`)
- `public/sw.js` (offline asset precache, `jk-shell-v3`)

**Tooling and configuration:**

- `next.config.ts` (optional `NEXT_DIST_DIR`)
- `playwright.dev.config.ts` (new)
- `package.json`: `test:e2e:dev`; cross-platform `test:fw` and `test:py`; devDependency `@axe-core/playwright` 4.14.1 (MPL-2.0, free, installed with `--ignore-scripts`)
- `package-lock.json`, `tsconfig.json`, `eslint.config.mjs`, `.gitignore` (ignore `.next-*`)
- `scripts/test-firmware.mjs`, `scripts/test-python.mjs` (new)
- `README.md` (test commands)

**Tests:**

- `tests/e2e/auth-runtime.spec.ts`, `tests/e2e/a11y-responsive.spec.ts`, `tests/unit/valve.test.ts` (new)
- `tests/e2e/flows.spec.ts`: the Help page now has two `1906` links, so the lookup uses `.first()`

No files were deleted. The `jk_dev` database, your account and your household were not touched.

## 8. Git commits (Phase 1.1)

```
377af11 Phase 1.1: auth workflow regression tests; pages no longer assume the layout redirected
4561960 Phase 1.1 verification: offline fallback fix, axe/responsive suite, cross-platform tests
26e1c08 Phase 1.1 UI fixes: valve status honesty, welcome above the fold, header, nav focus, empty states
5b3eee8 Fix dev runtime error after login (frame.join / enqueueModel is not a function)
```

This report and the control-experiment update are committed separately after these.

## 9. Remaining limitations and tests not possible here

- **Needs physical devices or external services, so not tested:**
  - ESP32 hardware and the real gas valve (never operated)
  - Real internet email (local mode uses the local mailbox by design)
  - Real Web Push delivery (VAPID keys not configured locally)
  - Google sign-in (Supabase mode)
  - Installation and splash on a physical Android or iOS device
  - Screen-reader walkthroughs with TalkBack or NVDA (axe covers automated rules only)
- **VS Code Mobile Preview:** not driven directly; see §1.
- **Offline page language:** the page is pre-rendered once, so it shows the steps in English regardless of the user's language. This predates Phase 1. Web fonts are not precached, so offline text uses system fonts.
- **Translations:** the 3 new Kannada and Hindi strings were written for this phase; a native-speaker review is recommended.
- **Next.js version split:** the bundled RSC client and server canary builds differ inside `next@15.5.29` (§1). It is harmless after the fix, but worth re-checking on the next Next.js upgrade.
- **Valve state at the database level:** `create_virtual_device()` still writes `valve_reported='open'`. The presentation no longer trusts it. Changing the default would need a migration, which was deliberately left out of a UI-fix phase.
