-- LOCAL ONLY. Recreates the small part of Supabase that the core migrations rely on
-- (roles, auth.users, auth.uid()) so the same schema and RLS policies run on a plain
-- PostgreSQL 15+ server. scripts/migrate.ts skips this file when auth.users already
-- exists (that is, on a real Supabase project).

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

grant anon, authenticated, service_role to current_user;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(
    coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
             (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')),
    '')::uuid
$$;

create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.jwt() to anon, authenticated, service_role;

-- Local credential store. Never used on Supabase (Supabase Auth owns passwords there).
create schema if not exists local_auth;
revoke all on schema local_auth from public, anon, authenticated;

create table if not exists local_auth.credentials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  password_hash text not null,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists local_auth.email_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('verify', 'reset')),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

-- Local "mailbox": stands in for an SMTP provider during development and demos.
create table if not exists local_auth.mail_outbox (
  id bigserial primary key,
  to_email text not null,
  subject text not null,
  body text not null,
  link text,
  created_at timestamptz not null default now()
);

-- Phase 2: server-side sessions. The cookie holds an opaque random token; only its SHA-256
-- digest is stored. Logout, password changes and "sign out other sessions" revoke rows, so
-- a copied cookie stops working. reauth_at records the last password re-entry (sensitive
-- actions require it to be recent).
create table if not exists local_auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique check (char_length(token_hash) = 64),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  reauth_at timestamptz,
  revoked_at timestamptz,
  user_agent text check (char_length(user_agent) <= 200)
);
create index if not exists sessions_user_live on local_auth.sessions (user_id) where revoked_at is null;
alter table local_auth.credentials add column if not exists password_changed_at timestamptz;
