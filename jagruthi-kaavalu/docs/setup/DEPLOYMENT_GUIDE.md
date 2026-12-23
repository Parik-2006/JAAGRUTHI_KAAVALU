# Deployment guide

Nothing has been deployed. Deployment, Supabase project creation and any credential setup
need your explicit go-ahead; none of it was done in this work.

## A. Local (verified)

Requirements: Node 20+ (tested on 22), PostgreSQL 15+ (tested on 16), Python 3.11+ for ML.

```bash
npm ci
cp .env.example .env.local            # then set SESSION_SECRET (openssl rand -hex 32)
npm run vapid >> .env.local           # optional: enables Web Push
createdb jk_dev && createdb jk_test    # as a Postgres superuser
npm run db:reset                      # migrate + seed demo data (local hosts only)
npm run build && npm start            # http://localhost:3000
```

To reach it from a phone on the same Wi-Fi, use `http://<laptop-ip>:3000`. Push notifications and the service worker need HTTPS (or localhost), so on a phone use a deployed HTTPS URL to test push.

## B. Supabase + Vercel (implemented, live verification pending)

1. Create a Supabase Free project. Copy the session-pooler connection string (port 5432) into `DATABASE_URL`, and the project URL and anon key into `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
2. Apply migrations: `DATABASE_URL=... npx tsx scripts/migrate.ts` (the local auth shim is skipped automatically because `auth.users` exists). Do not use `--reset` against Supabase; the script refuses non-local hosts.
3. Promote an engineer: `update public.profiles set system_role = 'system_admin' where email = '...';` in the SQL editor.
4. Auth: enable Email provider and Google provider (Google Cloud OAuth client, redirect `https://<project>.supabase.co/auth/v1/callback`). Add `https://<your-app>/auth/callback` to Supabase redirect URLs. Set `AUTH_MODE=supabase` and `NEXT_PUBLIC_AUTH_MODE=supabase`.
5. Email: the default Supabase SMTP only delivers to your Supabase team members. For other users configure a custom SMTP provider with a free tier, or rely on shareable invitation links (always shown to the admin).
6. Vercel Hobby: import the GitHub repo, set the env vars above plus `SESSION_SECRET`, `APP_URL`, VAPID keys, optional `CRON_SECRET`. Keep `LOCAL_MAILBOX` unset in production.
7. Optional offline sweep: a GitHub Actions workflow calling `GET /api/cron/offline-check` with `Authorization: Bearer $CRON_SECRET` every 5 minutes.
8. Keep the Supabase project active (free projects pause after a week idle); resume it from the dashboard before a demo.

## C. ESP32

See `ESP32_INTEGRATION.md`. Point `API_BASE` at the HTTPS URL and set `ROOT_CA_PEM` for that host.
