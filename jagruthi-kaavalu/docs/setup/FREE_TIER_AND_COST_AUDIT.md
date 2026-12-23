# Free tier and cost audit

Verification date: 29 November 2026 (official pages read on that date). Re-check before any
deployment; plans change. No billing has been enabled and no external service has been
created or configured by this work. Total software/cloud spend: ₹0.

## External services

| Service | Purpose | Free-tier limits (official) | Card / billing | Restrictions | Expected use | Hidden-cost risk | Free alternative / local fallback |
|---|---|---|---|---|---|---|---|
| Supabase Free (supabase.com/pricing) | Postgres, Auth, optional Realtime | 500 MB database per project, 50,000 MAU, 5 GB egress, 1 GB storage, 2 active projects. Free projects pause after 1 week of inactivity. | No card for Free | Default auth SMTP delivers only to the project team's addresses and is heavily rate limited; custom SMTP needed for real users | 4 accounts per household, a few households; telemetry about 35k rows/day per device at 2.5 s | None while on Free; pausing breaks a demo after a quiet week | Local PostgreSQL 15+ (`AUTH_MODE=local`) runs the identical schema; Neon Free is a drop-in Postgres if Supabase Auth is not needed |
| Vercel Hobby (vercel.com/docs/plans/hobby) | Hosting Next.js | Free; personal, non-commercial use only (fair use guidelines); usage caps per 30 days, Hobby is not charged for overage but may be paused | No card | Non-commercial only. An unpaid academic project fits "personal, non-commercial"; confirm with the institution if it is ever used by real customers | Low: polling every 4 s per open tab, telemetry every 10 s per device | Account pause if limits exceeded | `npm run build && npm start` on any laptop or a college server |
| Web Push via browser push services (FCM/Mozilla/Apple) | Alert delivery | Free, no account; VAPID keys generated locally (`npm run vapid`) | None | Delivery not guaranteed; iOS requires the PWA installed to the home screen | One push per alert per subscription | None | In-app alert centre with 4 s polling |
| Google OAuth (via Supabase Auth) | "Continue with Google" | Free | None | Requires a Google Cloud OAuth client (free); not configured here | Sign-ins only | None | Email + password |
| GitHub (free) | Repository, optional Actions cron for `/api/cron/offline-check` | Actions minutes free for public repos | None | Do not store secrets in the repo | One request every 5 min | Private-repo minutes are limited | Lazy offline detection on page load (already implemented) |

Not used: paid AI APIs, SMS, paid email, paid UI kits, premium fonts, paid charts, paid cloud functions, Python hosting.

## Packages (all free and open source)

| Package | Licence | Why it is here |
|---|---|---|
| next, react, react-dom | MIT | app framework |
| tailwindcss, @tailwindcss/postcss | MIT | styling with design tokens |
| @radix-ui/react-dialog | MIT | accessible dialogs (only Radix primitive used) |
| lucide-react | ISC | icons |
| next-intl | MIT | en / kn / hi |
| zod | MIT | validation, shared client/server |
| recharts | MIT | charts |
| driver.js | MIT | guided tours |
| sonner | MIT | toasts |
| postgres | Unlicense | database driver |
| web-push | MPL-2.0 | VAPID push |
| @supabase/ssr, @supabase/supabase-js | MIT | Supabase Auth mode |
| @fontsource/noto-sans(-kannada, -devanagari) | OFL-1.1 | self-hosted fonts |
| Python: pandas, numpy, scikit-learn, scipy, joblib, matplotlib | BSD / PSF-style | local ML |

shadcn/ui was not added as a package: the handful of components needed (button, field, dialog, badge, tabs) are hand-written on Radix and Tailwind, which avoids an extra layer. Motion/Framer Motion, TanStack Query, Zustand and ECharts were not needed.

## Free-tier protections built in

- Readings are downsampled in SQL (`date_bin`) before charts; telemetry polling is limited to 600 rows.
- `purge_old_readings(30)` deletes readings older than 30 days except sessions marked "keep full resolution"; run from the engineer console.
- The engineer overview shows database size against the 500 MB Free limit.
- Polling pauses when the tab is hidden; simulations stop after 5 minutes without a tick.
- Rate limits on login, registration, invitations, pairing, ticks, shut-off and device endpoints (Postgres fixed window).
- If cloud limits are hit, the household device still protects locally; the app degrades to Offline/Unavailable, never to a reassuring state.

## Rough storage estimate

One physical device at 2.5 s produces about 34,560 readings/day. At roughly 250 bytes per row including indexes, that is about 8.6 MB/day, so the 500 MB Free database holds about 7 weeks for one device without retention. With 30-day retention it stays near 260 MB. For more devices, raise the upload interval or aggregate older data.
