# UI/UX design system

## Tokens (`app/globals.css`)

| Token | Value | Use |
|---|---|---|
| --bg | #F7F3E8 | page |
| --bg-2 | #FFFDF7 | cards, inputs |
| --surface | #EFE8D8 | secondary panels, tab track |
| --text | #292A24 | body (13.1:1 on bg) |
| --text-2 | #5C5E55 | secondary (was #66685F; changed to pass AA on muted green, now ≥5.2:1) |
| --accent | #315C45 | primary actions, "monitoring active" |
| --accent-soft | #DCE8D8 | ok backgrounds |
| --warn | #8F540F | warnings (was #A66212 at 4.33:1; now 5.5:1) |
| --danger | #B42318 | emergencies (white on red 6.6:1) |
| --info | #315B87 | information, simulation badges |
| --border | #DDD6C6 | hairlines |

Radius 14 px (cards) / 22 px (status panel). One soft shadow. Buttons and inputs are at least 48 px tall; the emergency shut-off on the alert screen is 64 px.

Fonts: Noto Sans, Noto Sans Kannada, Noto Sans Devanagari, self-hosted via @fontsource (OFL). Kannada and Hindi get line-height 1.7.

## Patterns

- Status is always icon + title + sentence, never colour alone. Stale or missing data never shows the green state (`deriveHomeState` + client staleness override).
- Progressive disclosure: household users see five sections; admin management sits behind one button; the engineer console splits into nine tabs.
- Every chart has title, units on the axis, legend, tooltip, a one-line explanation, an empty state and a table view toggle.
- Empty, loading (skeletons) and error states are explicit. API errors map to translated sentences.
- Motion is limited to a fade-up, a pulse ring on an active emergency button, and tour transitions. `prefers-reduced-motion` and a per-user setting disable them.
- Keyboard: skip link, visible 3 px focus ring, Radix dialogs trap focus, Escape hides the emergency overlay (a red banner remains).
- The emergency overlay has no "No" button. Closing it leaves a banner until the alert ends.

## Tours

`components/Tour.tsx` (Driver.js). Every major page across the three roles has its own tour (`messages/*.json` → `tour.<page>`), auto-started once, replayable from the page and from Help, progress saved per user, reset from Help. Tours are destroyed when an emergency appears and never start over one. Practice missions use the virtual device only.

## Screens

Household: Home, Alerts, History, Safety & Help, Profile, Practice. Admin: Overview, Family, Device, Analytics, Activity. Engineer: Overview, Devices, Live telemetry, Sensor analysis, Event analytics, Data collection, Simulation lab, AIML lab, Security & audit. Screenshots used for review are reproducible with the Playwright script described in TESTING_REPORT.md.
