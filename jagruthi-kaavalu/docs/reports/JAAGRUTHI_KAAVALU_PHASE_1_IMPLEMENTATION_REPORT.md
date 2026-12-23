# Jagruthi Kaavalu: Phase 1 implementation report

**Scope:** premium UI/UX redesign, brand integration, design system and repository restructuring.
**Branch:** `feature/phase-1-premium-ui-ux`, based on `master` at `fee4fba`. Nothing was pushed, merged or deployed.
**Date:** 2026-11-29.

## 1. Executive summary

Phase 1 delivered six things:

- The repository was reorganised: application code moved into `src/` and documentation into topic folders.
- The supplied logo was integrated across the app without modifying the original file.
- A token-based design system was introduced.
- Every household-facing screen was redesigned: welcome, login, registration, verification, onboarding, home, navigation, alerts, history, Safety & Help, profile, tours, emergency overlay and offline page.
- The redesign was validated with lint, typecheck, 75 unit and integration tests, a production build, 7 Playwright end-to-end flows, firmware tests, a contrast check and before/after screenshots at 320, 390 and 1440 px.
- The one npm audit finding (high) was fixed without a breaking upgrade.

Backend logic was not changed. That covers authentication, authorization, RLS, status derivation and the shut-off command lifecycle. The development database `jk_dev` was never reset or written by tests. All validation ran against the isolated `jk_test` and `jk_e2e` databases.

## 2. Initial codebase assessment

- **Stack:** Next.js 15.5.29, React 19, TypeScript 6, Tailwind CSS 4.3, next-intl 4, `postgres` driver, Radix Dialog, lucide-react, sonner, zod 4, Recharts 3 and driver.js.
- **Baseline checks:** lint clean, typecheck clean, 75/75 tests passing. Git working tree was clean on `master` with one commit.
- **Strengths to preserve:**
  - `deriveHomeState` never reassures on stale or missing data.
  - Idempotent shut-off with no confirmation delay.
  - The emergency overlay has no "No" button.
  - RLS-scoped queries.
  - Tours that are destroyed when an emergency appears.
  - Full key parity across English, Kannada and Hindi, enforced by `tests/unit/i18n.test.ts`.
- **Issues found:**
  - Application code, docs and tooling were mixed at the repository root, and there was an empty `features/` folder.
  - Global component classes (`.btn`, `.card`, …) were unlayered CSS, so Tailwind utilities such as `min-h-10` on a `.btn` were silently ignored. This is the cascade-layer issue fixed in §8.
  - Large unused areas on auth screens, little brand presence, and a generic SVG mark instead of the project logo.
  - The Next.js dev badge overlapped the bottom navigation.
  - The bottom navigation had no safe-area padding, and `viewport-fit=cover` was missing.
  - Desktop showed a stretched phone column with a horizontal tab strip.
  - Safety steps used plain `<ol>` text, and helplines were small rows.
  - Hardcoded English accessibility labels: `aria-label="Main"` and `"Invitation link"`.
  - The check-email page said "We sent a verification link", even though no email leaves the computer in local mailbox mode.
  - `scripts/contrast.py` was cited in CSS but missing.
  - The e2e setup wrote to `/tmp`, which does not exist on Windows.

## 3. Original folder structure

```
app/ components/ hooks/ lib/ i18n/ messages/ types/ simulation/ features/(empty)
docs/ (16 flat .md files)  firmware/  ml/  public/  scripts/  supabase/  tests/
configs: package.json, tsconfig.json, next.config.ts, eslint.config.mjs, postcss.config.mjs, vitest.config.ts, playwright.config.ts
```

## 4. Final folder structure

```
src/{app,components/{branding,layout,ui,auth,onboarding,household,manage,system,charts},hooks,lib,i18n,messages,simulation,styles,types}
public/{branding,pwa,icons,sw.js}
supabase/{migrations,local}       (unchanged location)
firmware/jagruthi_kaavalu, firmware/test
ml/  scripts/  tests/{unit,integration,e2e,helpers}
docs/{architecture,setup,database,security,hardware,research,implementation,reports,archived}/ + docs/README.md
```

Several deviations from the suggested structure were deliberate:

- **`supabase/` stays put.** The Supabase CLI (`supabase db push` in the deployment guide) requires `supabase/migrations`. Migration filenames, order and content are untouched, so `jk_meta.migrations` records keep matching.
- **No `database/` folder.** It would only have duplicated `supabase/`.
- **Components are not split into one folder per page.** The existing feature folders (`household/`, `manage/`, `system/`, …) are already cohesive. Splitting them further would have added churn without improving clarity.
- **No empty folders were created.** That rules out `src/services`, `src/constants`, `public/illustrations` and similar; each new folder holds real files.

## 5. File relocation summary

All moves used `git mv`, and all path references were updated: the tsconfig and vitest `@` alias (now `src/`), the next-intl plugin path, `scripts/export-sim-dataset.ts` imports, doc code paths, and one code comment in `src/lib/server/mail.ts`.

| From | To |
|---|---|
| `app/`, `components/`, `hooks/`, `lib/`, `i18n/`, `messages/`, `types/`, `simulation/` | `src/…` (same internal structure) |
| `docs/PROJECT_ARCHITECTURE`, `ARCHITECTURE_DECISIONS`, `API_DOCUMENTATION`, `SIMULATION_ENGINE`, `SOFTWARE_REQUIREMENTS_SPECIFICATION` | `docs/architecture/` |
| `docs/DEPLOYMENT_GUIDE`, `FREE_TIER_AND_COST_AUDIT` | `docs/setup/` |
| `docs/DATABASE_SCHEMA` | `docs/database/` |
| `docs/SECURITY_AND_SAFETY`, `AUTHENTICATION_AND_AUTHORIZATION` | `docs/security/` |
| `docs/ESP32_INTEGRATION` | `docs/hardware/` |
| `docs/AIML_RESEARCH_METHODOLOGY` | `docs/research/` |
| `docs/MULTILINGUAL_IMPLEMENTATION`, `PROJECT_PROGRESS` | `docs/implementation/` |
| `docs/TESTING_REPORT` | `docs/reports/` |
| `docs/UI_UX_DESIGN_SYSTEM` (superseded) | `docs/archived/` (content unchanged) |

Totals against `master`: **175 files relocated**. Of these, 151 were detected as renames; the other 24 were relocated and then substantially rewritten, so git shows them as delete plus add. In both cases the file exists at its new path.

The empty, untracked `features/` directory was removed. It contained no files.

## 6. File preservation verification

- **Before the move:** a content-hash inventory was taken (`git ls-files -s`, 226 tracked files).
- **After the move:** every original blob hash was still present, except the 10 files intentionally edited for path updates, which exist at their new paths.
- **After all phases:** every path that `git diff -M --name-status master` reports as deleted was checked for a counterpart under `src/` or `docs/archived/`. All 24 had one. **No meaningful file was lost.**
- **Files outside the repository** in `P:\5TH SEM MAIN EL` were left untouched: `CODES/` Arduino test sketches, the project `.docx` and `.md`, and `logo.jpeg`.
- **Ignored and private files** were left in place: `.env.local`, `node_modules`, `.pytest_cache`. The generated caches `.next` and `tsconfig.tsbuildinfo` were deleted and regenerate on the next build.

## 7. Branding and logo integration

- **Location:** the logo is at `P:\5TH SEM MAIN EL\logo.jpeg`, one level *above* the repository root (not inside it). It is a 1254×1254 progressive JPEG with RGB colour and a solid black background.
- **Original:** copied byte-identical to `public/branding/logo-original.jpeg`. Both files have SHA-256 `381877f9…7f559`. The file in the parent folder was left where it was.
- **Display derivatives:** the black canvas was flood-filled to transparent from the four corners with a 1 px softened edge, then cropped square. The output is `logo-transparent.png` plus 512, 256 and 128 px PNGs. On cream, the result was checked visually and shows no dark fringe. The mark itself was not redrawn, recoloured or distorted.
- **Components** (`src/components/branding/`):
  - `BrandLogo`: picks a size-appropriate file, has alt text in both scripts, and can be marked decorative.
  - `AppBrand`: header lock-up of logo, name and household.
  - `AuthBranding`.
  - `BrandedShell` (in `src/components/layout/`).
  - The previous SVG `Logo.tsx` is kept as an unused fallback.
- **Placement:**
  - **Welcome:** large logo. The logo already carries ಜಾಗೃತಿ ಕಾವಲು / JAGRUTHI KAAVALU, so the name is not repeated as text.
  - **Login, register, verification, forgot and reset:** centred 124 px logo above the form card.
  - **Onboarding and invitation pages:** branded header.
  - **App, manage and system headers:** compact 40 px logo with the household name. Safety status remains dominant.
  - **Offline page:** the logo is precached.
  - **PWA:** manifest, splash and home-screen icon.
- **PWA icons** (`public/pwa/`):
  - `icon-192`, `icon-512`: logo on cream at 88%.
  - `maskable-192`, `maskable-512`: 72%, inside the 80% safe zone.
  - `apple-touch-icon` (180).
  - At 32 and 48 px the logo's lettering was illegible in test renders, so the existing shield `public/icons/icon.svg` remains the favicon.
  - The old `public/icons/*` files are unchanged and still served. The badge icon still uses `/icons/icon-192.png`.

## 8. Design system

The full details are in `docs/architecture/DESIGN_SYSTEM.md`. Highlights:

- **`src/styles/tokens.css`** holds tokens for background, surface, text, brand, semantic status, borders, focus, type scale, radii, shadows, component heights, safe areas, motion and z-index.
- **Colours are aligned to the logo.** The suggested palette was refined: warning amber `#A66A24` fails AA on cream and became `#8A4F0C`, and muted gold `#BE944D` is decorative only. `python scripts/contrast.py` reports 33/33 PASS.
- **Cascade layers:** base and component styles now live in `@layer base` and `@layer components`, so utilities override them correctly. This fixed the desktop side navigation and a set of earlier silently-ignored overrides.
- **Tailwind source scanning** now excludes `docs/`, `firmware/`, `ml/`, `supabase/`, `tests/` and `scripts/`. Previously, writing screenshots or docs triggered CSS rebuilds and occasional 500 errors in `next dev`.

## 9. UI/UX changes

- **Shared:** sticky translucent header; segmented controls for language and history ranges; icon tiles; notices; consistent card radius and elevation; loading spinners on all async buttons; and safe-area handling for the header, bottom navigation, emergency overlay and banner, auth screens and toasts.
- **Motion:** subtle entrance (`fade-up`, `stagger`), press scale and switch transitions. All of it is disabled by reduced-motion settings. Emergency content never flashes: an active leak uses a slow expanding ring.

## 10. Screen-by-screen improvements

| Screen | Changes |
|---|---|
| Welcome | Large logo, gold tagline, title, three feature rows (watch, warn everyone, request shut-off), segmented language radio group, "Get started" and "I already have an account", join-by-invitation guidance, prototype disclaimer. Two-column layout on desktop. |
| Login | Back link and language selector; centred logo; one card with title and subtitle; labelled inputs; password visibility toggle (`aria-pressed`); forgot-password link; inline error notice; loading state; confirmation after a password reset (`?reset=1` was previously ignored); create-account link. **The Google button is not rendered in local auth mode**, and appears only when `NEXT_PUBLIC_AUTH_MODE=supabase`. |
| Register | A choice screen separating "Register a new household" from "Join an existing household". There is no join-by-code backend, so the join card explains the invitation link. The form has a **live password checklist** mirroring `passwordSchema` (8+ characters, a letter, a number) and field-level errors. Duplicate accounts are deliberately *not* revealed: the backend emails the existing owner instead (anti-enumeration), and this behaviour is preserved. |
| Check email / verify | Envelope tile. **In local mode the text says the link is in the local mailbox and that no internet email was sent.** Mailbox link only when `LOCAL_MAILBOX=1`. Resend with a loading state. Verify shows a spinner, then success or failure. |
| Onboarding | Labelled 3-step stepper (Household → Device → Family) with ticks. Physical device card (green, "Real gas sensor") clearly separated from a dashed virtual card ("Practice only — a virtual device does not protect your home"). Pairing-code input in large monospace. Back button on step 3. Per-action spinners. Backend calls unchanged. |
| Home | Household name and virtual badge, then the status hero (icon, title, explanation, "Updated …", one next action: connect device, start practice, or Safety & Help), then the emergency panel (one-tap shut-off, hint, live command status), device tile (connected/not, physical/virtual, last communication), gas tile ("as reported"; muted with last-update time when the device is offline), latest alert card (severity, active/ended, simulation, time) or an empty state, room conditions, and the disclaimer. Two columns on desktop. |
| Header and navigation | Role-gated "Manage household" (icon-only on phones) and engineering-console link. Bottom bar with 68 px targets, pill active state, an active-leak dot with screen-reader text, a translated `aria-label`, and safe-area padding. Side navigation from 768 px. Content padding means the bar never covers content. |
| Alerts | Active and earlier sections; severity rail, icon and badge; device and time metadata; numbered immediate actions for active leaks; command status; per-item acknowledgement with a spinner; meaningful empty states. |
| History | Segmented Today / 7 days / 30 days (unchanged URLs); event count; sticky day headers; timeline cards with kind-coloured markers plus text. |
| Safety & Help | Red header band and **always-expanded numbered leak steps** (text unchanged), source note, one-tap helpline cards (1906 emphasised), collapsible "Learn how it works" and FAQ, tutorials panel, disclaimer. |
| Profile | Initials avatar, name and email, household and role rows, a manage-household row for admins, language, honest push status (unsupported / not configured / blocked / on / enable), an accessible switch for larger text, install hint, logout, leave household (confirm dialog). |
| Tours | Design-system popovers, 44 px buttons, progress in gold, viewport-clamped width, smooth scroll only without reduced motion. Tapping outside ends the tour immediately, and the highlighted element stays usable. Tours are still destroyed when an emergency appears. |
| Emergency overlay | Same structure, buttons, labels and logic. Larger icon tile, numbered steps, safe-area padding, and a 44 px sticky banner. |
| Offline | Logo, warning notice, numbered leak steps, large call-1906 button. |
| Manage and system | Inherit tokens, components and restyled tabs. No feature or analytics changes (§19). |

## 11. Components created or updated

- **Created:**
  - `branding/BrandLogo`, `branding/AppBrand`, `branding/AuthBranding`
  - `layout/BrandedShell`
  - `src/styles/tokens.css`
  - `scripts/contrast.py`, `scripts/capture-screens.ts`
- **Rewritten:** `globals.css`, `AppHeader`, `AppNav`, `PageHeader`, `Pwa`, `ui/Field`, `ui/Badge`, `ui/EmptyState`, `auth/AuthForms`, `auth/ResendButton`, `onboarding/Onboarding`, `household/HomeView`, `household/StatusHero`, `household/AlertsView`, `household/TutorialControls`, and the welcome, auth, help, history, profile and offline pages.
- **Restyled only:** `ShutoffButton` (classes and spinner; logic untouched), `EmergencyOverlay`, `Dialog`, `Tabs`, `Tour` (driver options), `LanguageSwitcher`, `InviteForm`, `AcceptInvite`, `TokenForms`, and the manage and system layouts.

## 12. Dependencies

**No new packages.** Each suggested library was checked against what the project already had:

| Suggested | Decision |
|---|---|
| Tailwind, Lucide, Sonner, Radix, Zod, Recharts | Already installed and used. |
| shadcn/ui | Not added. Its value is copy-in primitives, and the existing class-based components plus Radix Dialog cover the need without a second styling system. |
| Motion / Framer Motion | Not added. CSS transitions cover the subtle motion required, and avoiding a JS animation runtime is better on low-end Android. |
| Vaul | Not added. There is no drawer use case in Phase 1. |
| React Hook Form | Not added. The forms are small, already validated with zod, and covered by e2e tests, so rewriting them carried risk without benefit. |

**Updated:** a `package.json` `overrides` entry (`next → postcss: $postcss`) makes Next's bundled PostCSS resolve to the project's 8.5.34 instead of 8.4.31 (§17). This was installed with `--ignore-scripts`. No other versions changed.

## 13. Accessibility improvements

- All text tokens are at least 4.5:1, and form-control borders at least 3:1 (verified by script).
- Status is never conveyed by colour alone: icon plus words everywhere, including the timeline and alert severity.
- Visible 3 px focus rings, and a skip link styled to appear on focus.
- Accessible labels for all new controls: the password toggle (`aria-pressed`, translated labels), the navigation, the switch (`role="switch"`), the stepper (`aria-current="step"`), and helpline links ("Call 1906 — LPG emergency…").
- 44 px minimum targets (`.btn-sm`, `.btn-icon`, tour buttons, segmented items), and 68 px navigation targets.
- `aria-live` on the status hero and step and count changes; `aria-busy` on submitting forms.
- Reduced motion is respected everywhere, including tours. The larger-text preference is preserved, and rem-based sizing scales with it.

## 14. Responsive design validation

Screenshots were captured with Chrome via Playwright against `jk_e2e` demo data at **320×640, 390×844 and 1440×900**. They are in `docs/reports/screenshots/before|after`.

- **320 px:** no horizontal scrolling. Long Kannada and Hindi labels wrap correctly; the e2e test "alerts and help in Hindi fit on a phone" passes. The header product name truncates gracefully.
- **1440 px:** side navigation, a constrained content column, and a two-column home dashboard.
- **Not individually captured:** 360, 375, 393, 414, 430, 768 and 1024 px, and landscape orientation. The layout is fluid between the tested breakpoints (`md` switches at 768 px), but those widths are **not separately verified**.

## 15. Multilingual implementation

- **New keys:** 36 keys were added with real Kannada and Hindi translations, including `common.showPassword`, `common.hidePassword`, `common.mainNav`, `auth.pwLength`, `auth.checkEmailBodyLocal`, `onboarding.*` step labels and tags, `home.safetyStatus`, `history.count` (ICU plural) and `family.linkLabel`.
- **Parity:** the i18n parity, placeholder and non-empty tests pass.
- **No hardcoded English in household UI:** all new user-facing household UI text goes through next-intl. Remaining English-only text is limited to the developer-only `/dev/mailbox` page and the system console's existing technical labels.
- **Fonts:** Noto Sans Kannada and Devanagari 700 weights were added so headings render true bold rather than synthetic bold.

## 16. PWA improvements

- **Manifest:** theme and background colour `#F5F0E4`, `id`, `lang`, `categories`, and four icons (two `any`, two `maskable`).
- **Metadata:** `viewport-fit=cover`, `colorScheme`, Apple touch icon, and phone-number auto-linking disabled.
- **Service worker:**
  - Cache bumped to `jk-shell-v2`, so clients drop the old icons.
  - The offline page, PWA icon and logo are precached.
  - `/pwa/` and `/branding/` are served cache-first.
  - API responses are still never cached.
- **Development:**
  - Any stale service worker and `jk-shell*` caches are removed automatically.
  - The Next.js dev badge is hidden via `devIndicators: false`. This is supported in Next 15.5 (`config-shared.d.ts`), and errors still show in the overlay.
  - Fast Refresh is unaffected.
- **Verification:** the production build emits `/manifest.webmanifest`. Installation on a real Android or iOS device was **not** tested.

## 17. Security and dependency findings

- **Before:** `npm audit` reported 1 high (postcss ≤ 8.5.22: CSS-stringify XSS and sourceMappingURL file-read advisories) and 1 moderate (next, via its bundled postcss). Both were transitive: postcss is a build-time dependency of `next`.
- **Rejected fix:** `npm audit fix --force` would install Next 16, which is a breaking change. Next 15.5.29 is the newest 15.x and still pins postcss 8.4.31.
- **Applied fix:** an npm override to postcss 8.5.34, the same major version. **Result: `found 0 vulnerabilities`.** Build and all tests pass afterwards.
- **Not addressed:** deprecation warnings from transitive install-time packages were not changed.
- **Secrets:**
  - `.env.local` is ignored (`.gitignore: .env*.local`), and `firmware/jagruthi_kaavalu/secrets.h` is ignored by `firmware/.gitignore`.
  - Secrets were never printed in this work: database URLs were masked in all logs.
  - Screenshots use demo data only. Invitation tokens and device secrets printed by the e2e seed belong to the disposable `jk_e2e` database and are not recorded anywhere.
- **Unchanged:** authentication, session handling, rate limits, RLS, role checks and household isolation. The registration flow's anti-enumeration behaviour was kept intentionally.
- **Recommendation:** the demo password `kaavalu2026`, `SESSION_SECRET` values and seed-printed device secrets are local demonstration values and must not be reused in any deployment.

## 18. Test commands and actual results

| Command | Result |
|---|---|
| `npm run lint` | Pass, no warnings |
| `npm run typecheck` | Pass |
| `npm run test` (vitest, 7 files: unit + Postgres integration on `jk_test`) | **75/75 passed** |
| `npm run build` | **Succeeded**; all routes compiled |
| `npx playwright test` with `E2E_DATABASE_URL` → `jk_e2e` (production server on :3100, system Chrome) | **7/7 passed**: welcome in 3 languages, registration → local mailbox verification → household → virtual device → invite, practice emergency with simulated shut-off, member restrictions and Hindi layout, family capacity, engineer console, device HTTP API |
| `python scripts/contrast.py` | 33/33 PASS |
| Firmware detection test (`g++ … firmware/test/detection_test.cpp`) | "detection parity: all checks passed". `npm run test:fw` itself fails on Windows because it writes to `/tmp`, which is a pre-existing script issue, so the same command was compiled to a temp folder. |
| `npm run test:py` | **Not run**: `pytest` is not installed in this Python environment, and `python3` is not on PATH on Windows |
| `npm audit` | 0 vulnerabilities after the override |

Fixes made during the final review:

- **Alerts page.** Alert cards were defined inside the polling component, so every 5-second poll remounted them. That replayed the entrance animation (the active leak card blinked) and reset the shut-off button's state. The cards are now a module-level component. This was verified on `jk_e2e`: the active card's DOM node survived more than two polls (`PASS`).
- **Offline banner.** It sat above the red emergency banner (z 45 vs 40); it now stays in normal page flow.
- **Touch targets.** The cascade-layer fix made leftover `min-h-9` and `min-h-10` on admin and system buttons and inputs take effect. All were raised to `min-h-11` (44 px).
- **Dev-mode smoke test.** After the dependency override, `next dev` serves `/` and `/auth/login` with status 200.

Fix made to support testing: `tests/e2e/global-setup.ts` and `helpers.ts` now use `os.tmpdir()` instead of `/tmp`. Previously the e2e suite could not start on Windows.

**Not tested:**

- Real gas hardware. No physical valve was operated; emergency UI was exercised only through the virtual-device simulation.
- Real internet email.
- Real Web Push delivery. VAPID keys are not configured locally; the profile page shows "not configured" honestly.
- Installation on Android or iOS.
- Google sign-in (Supabase mode).
- Screen-reader walkthrough with NVDA or TalkBack.

## 19. Existing functionality preserved

The following all work as before, and the e2e suite exercises most of them:

- Routes and URLs
- Login, logout, registration and verification
- Household creation, invitations and capacity limits
- Role gating: members cannot reach `/app/manage` or `/system`
- Virtual practice, and the shut-off command lifecycle and its idempotency
- The emergency overlay (no "No" button; the sticky banner stays)
- Tours (all `data-tour` anchors kept), language switching and the larger-text preference
- Push enablement, leave household, admin consoles and the device HTTP API

The only deliberate behaviour changes are:

- The Google button is hidden in local mode.
- The check-email wording is accurate in local mode.
- Login shows a confirmation after a password reset.
- Tapping outside a tour closes it.
- The welcome e2e assertion now checks the logo's accessible name instead of duplicated title text.

Administrator dashboards received only design-system styling. There was no feature expansion and no new analytics.

## 20. Known limitations

- Only 320, 390 and 1440 px were captured. Other listed widths and landscape orientation were not individually checked.
- There is no automated axe or WCAG scan; accessibility was reviewed by code and screenshots.
- The header product name truncates at 320 px. This is acceptable, but a shorter mark-only header for very narrow screens could be considered.
- `npm run test:fw` and `npm run test:py` still assume POSIX (`/tmp`, `python3`).
- Push notifications are not configured locally, so the enable flow was not exercised end to end.
- The household name appears both in the header context and as the Home heading. This is intentional for orientation, but could be simplified.

## 21. Pending work

- Make `test:fw` and `test:py` cross-platform.
- Add an automated accessibility check (e.g. `@axe-core/playwright`, MIT) to the e2e suite.
- Verify on a physical Android phone: install, splash, safe areas, keyboard overlap on forms.
- Configure VAPID keys and test push on a device.

## 22. Recommendations for Phase 2

- Household administrator dashboard: device health over time, member activity and alert response times, all from real data, using Recharts already in the project.
- System administrator console: apply the new layout patterns (side navigation, dense tables) and paginate long lists.
- Add a mark-only compact logo variant for headers under 360 px, produced from the original with the designer's approval.
- Consider a deliberate decision on moving `supabase/` once the Supabase CLI workflow is settled; it is not recommended while the CLI is in use.
- Expand the e2e suite with visual regression on the screenshots captured by `scripts/capture-screens.ts`.
