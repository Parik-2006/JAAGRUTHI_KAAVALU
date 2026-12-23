# Design system

This document supersedes `docs/archived/UI_UX_DESIGN_SYSTEM.md`, which is kept for the record.

## Principles

- **Safety status comes first.** On Home, the status panel, the emergency shut-off button and device connectivity are the most prominent elements. Branding stays compact.
- **Never reassure without data.** Status comes from `src/lib/domain/status.ts`, which never yields "Monitoring active" for missing, stale or invalid readings. The UI adds one more rule: if the phone cannot reach the server, "Monitoring active" is shown as "Monitoring unavailable".
- **Colour never carries meaning alone.** Every state pairs an icon with words. Red is reserved for emergencies and destructive actions.
- **Warm, quiet surfaces.** The background is cream, cards are warm white, borders are hairline and shadows are soft and warm-tinted. There are no gradients, neon colours, glass effects or 3D effects.
- **One codebase, every script.** Noto Sans, Noto Sans Kannada and Noto Sans Devanagari are self-hosted via `@fontsource` in weights 400/600/700. Line height is 1.7 for Kannada and Hindi.

## Where things live

| File | Contents |
|---|---|
| `src/styles/tokens.css` | All design tokens as CSS custom properties |
| `src/app/globals.css` | Tailwind theme mapping (`@theme inline`), base styles (`@layer base`), component classes (`@layer components`), motion and tour styling |
| `src/components/branding/` | `BrandLogo`, `AppBrand`, `AuthBranding` |
| `src/components/ui/` | `Badge`, `Dialog`/`Confirm`, `EmptyState`, `Field` (with password toggle) |
| `src/components/layout/BrandedShell.tsx` | Frame for onboarding and invitation pages |
| `scripts/contrast.py` | WCAG contrast check of the token palette (exits 1 on failure) |

Component classes sit in cascade layers so that Tailwind utilities can override them, for example `md:static` on `.bottom-nav` or `min-h-14` on `.btn`. In Tailwind v4, unlayered CSS beats utilities.

## Colour

Brand colours were sampled from the original logo: shield green `#0D4427`, cream `#FBE9D5`, red `#B61115`, saffron `#E78A11` and slate `#2F3D45`.

| Token | Value | Use | Contrast on `--bg` |
|---|---|---|---|
| `--bg` | `#F5F0E4` | App background | n/a |
| `--bg-2` | `#FFFDF7` | Cards, inputs | n/a |
| `--surface` | `#EEE8DA` | Muted fills, segmented controls | n/a |
| `--text` | `#262B24` | Primary text | 12.7:1 |
| `--text-2` | `#5A5E55` | Secondary text | 5.8:1 |
| `--accent` / `--accent-strong` | `#1F5A3F` / `#0D4427` | Primary actions, hover | 7.1:1; white on accent 8.1:1 |
| `--gold` | `#BE944D` | Decorative only (rules, dots) | not for text |
| `--gold-text` | `#7A5A1F` | Gold-toned text | 5.6:1 |
| `--danger` | `#B42318` | Emergency and destructive actions only | 5.8:1 |
| `--warn` | `#8A4F0C` | Warnings. Darkened from the suggested `#A66A24`, which fails AA on cream | 5.8:1 |
| `--info` | `#2F5A85` | Information, simulation and practice | 6.3:1 |
| `--border` / `--border-strong` | `#DDD5C5` / `#8C826F` | Card hairlines / form-control boundaries | strong: 3.3:1 (WCAG 1.4.11) |

Each semantic colour has a `-soft` background, and each text colour passes 4.5:1 on its soft background. Run `python scripts/contrast.py` to verify (33 checks).

## Type, space, shape and motion

- **Type scale (rem):** xs 0.75 · sm 0.875 · base 1 · lg 1.125 · xl 1.31 · 2xl 1.63 · 3xl 2. The "Larger text" profile setting scales `html` to 118%, so everything scales with it.
- **Radii:** 10 / 14 (controls) / 20 (cards) / 28 (hero panels).
- **Elevation:** `--shadow-sm`, `--shadow` (cards), `--shadow-lg` (raised, dialogs, tour).
- **Sizes:** controls 48 px; minimum touch target 44 px (`.btn-sm`, `.btn-icon`); header 60 px; bottom navigation 68 px plus the safe area.
- **Safe areas:** `viewport-fit=cover` plus `--safe-*` tokens. These are used by the header, bottom navigation, emergency overlay and banner, auth screens and toasts.
- **Motion:** 120/200/320 ms with `--ease-out`. Cards enter with `.fade-up` or `.stagger`, buttons press-scale to 0.98, and skeletons pulse in opacity only. The active-leak ring is a slow expanding ring, never a flash.
- **Reduced motion:** both `prefers-reduced-motion` and the in-app "reduce motion" preference disable all of these. Guided tours also turn off animation and smooth scroll.
- **Layers:** navigation and header 30, emergency banner 40, emergency overlay and dialogs 50, toasts 60.
- **Breakpoints:** Tailwind defaults. Below `md` the layout is a phone column with bottom navigation. At `md` and above it switches to side navigation plus a 4xl column. At `lg` and above, Home uses two columns.

## Component classes

- **Buttons:** `.btn` with `.btn-primary`, `.btn-secondary`, `.btn-soft`, `.btn-ghost` or `.btn-danger`, plus size modifiers `.btn-sm`, `.btn-lg` and `.btn-icon`.
- **Surfaces:** `.card`, `.card-flat`, `.card-link` (hover and press), `.panel-muted`, `.icon-tile` / `.icon-tile-lg`.
- **Forms:** `.input`, `.label`.
- **Notices:** `.notice` with `.notice-info`, `.notice-ok`, `.notice-warn`, `.notice-danger` or `.notice-muted`.
- **Segmented control:** `.segmented`, with the active child marked by `aria-current` or `aria-checked`.
- **Text:** `.eyebrow`, `.section-title`, `.gold-rule`, `.link`, `.muted`.
- **App shell:** `.app-header`, `.bottom-nav`, `.pb-nav`.
- **Loading and motion:** `.skeleton`, `.pulse-danger`, `.fade-up`, `.fade-in`, `.stagger`.

## Branding

The original logo (`public/branding/logo-original.jpeg`, 1254×1254 JPEG) is a byte-identical copy of the file supplied by the project team. For display, the solid black canvas around the shield was flood-filled to transparent from the four corners, with a 1 px softened edge. The mark itself was not redrawn, recoloured or distorted. Derivatives:

- `logo-transparent.png` (master)
- `logo-512.png`, `logo-256.png`, `logo-128.png`

`BrandLogo` serves these pre-sized files unoptimised so the service worker can cache them.

PWA icons in `public/pwa/` place the logo on the cream background. The maskable icons keep it inside the 80% safe zone. At 16–48 px the logo's lettering is illegible, so the existing shield `public/icons/icon.svg` stays the favicon. The old `public/icons/*` files are unchanged and still served.

Where the logo appears:

- **Welcome:** large logo. It carries both names, so no duplicated title text is shown.
- **Auth screens:** centred logo above the form card.
- **Onboarding and invitation pages:** compact header logo.
- **App and system header:** 40 px logo with the product name and household name.
- **Offline page.**
- **Manifest, splash and home-screen icon.**
