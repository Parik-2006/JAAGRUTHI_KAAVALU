-- Phase 4.5: control plane for database-per-household tenancy. Forward-only and non-destructive: no
-- existing row is rewritten except devices.assignment_generation, which is backfilled from current state.
--
-- In SHARED mode (the default, tenancy_settings.mode = 'shared') nothing below changes behaviour: no
-- tenant is registered, no job is created, projection tables stay empty.
-- In DATABASE mode this database is the CONTROL PLANE: identities, sessions, households, membership,
-- invitations, the device registry and credentials stay here (authoritative); household operational
-- data (telemetry, alerts, commands, notification logs, practice runs, rollups, household audit of those)
-- lives in one PostgreSQL database per household. Design: docs/architecture/PHYSICAL_HOUSEHOLD_TENANCY.md.

-- ================================================================ 1. mode
create table if not exists public.tenancy_settings (
  singleton     boolean primary key default true check (singleton),
  mode          text not null default 'shared' check (mode in ('shared', 'database')),
  -- 'jk_t' for real tenants, 'jk_tt' only in project-owned throwaway test control planes
  name_prefix   text not null default 'jk_t' check (name_prefix in ('jk_t', 'jk_tt')),
  tenant_schema_version int not null default 1 check (tenant_schema_version >= 1),
  changed_at    timestamptz not null default now()
);
insert into public.tenancy_settings (singleton) values (true) on conflict do nothing;

-- ================================================================ 2. tenant registry
-- One row per household that has (or is getting) its own database. Names are derived from the household
-- id on the server (never from user input or a request): <prefix>_<16 hex of sha256('jk-tenant:'||id)>.
create or replace function public.tenant_database_name(p_household uuid, p_prefix text) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select p_prefix || '_' || left(encode(sha256(convert_to('jk-tenant:' || p_household::text, 'UTF8')), 'hex'), 16)
$$;

create table if not exists public.tenant_databases (
  household_id     uuid primary key references public.households(id) on delete restrict,
  database_name    text not null unique check (database_name ~ '^jk_t[t]?_[0-9a-f]{16}$'),
  owner_role       text not null unique check (owner_role = database_name || '_o'),
  runtime_login    text not null unique check (runtime_login = database_name),
  maintenance_login text not null unique check (maintenance_login = database_name || '_m'),
  status           text not null default 'pending' check (status in
                     ('pending', 'provisioning', 'applying_schema', 'validating', 'ready', 'failed', 'retry_scheduled', 'upgrade_required', 'archived')),
  schema_version   int,
  is_test          boolean not null default false,
  credential_version int not null default 0,
  last_error_code  text check (char_length(last_error_code) <= 80),
  last_error_at    timestamptz,
  ready_at         timestamptz,
  archived_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists tenant_databases_status on public.tenant_databases (status);

-- ================================================================ 3. durable jobs (outbox)
-- Provisioning, device attach/release follow-ups, schema upgrades, rollups and platform synchronisation.
-- Claimed with FOR UPDATE SKIP LOCKED plus a lease, so concurrent workers never run the same job and a
-- crashed worker's job becomes claimable again when its lease expires. idempotency_key makes enqueueing
-- idempotent (a retried registration or a repeated trigger converges on one job).
create table if not exists public.tenant_jobs (
  id              bigserial primary key,
  household_id    uuid references public.households(id) on delete restrict,
  kind            text not null check (kind in ('provision', 'device_attach', 'device_release', 'migrate', 'rollup', 'sync', 'archive')),
  idempotency_key text not null unique check (char_length(idempotency_key) between 3 and 160),
  status          text not null default 'pending' check (status in ('pending', 'running', 'succeeded', 'failed', 'retry_scheduled', 'cancelled')),
  attempts        int not null default 0 check (attempts >= 0),
  max_attempts    int not null default 8 check (max_attempts between 1 and 100),
  run_after       timestamptz not null default now(),
  lease_owner     text check (char_length(lease_owner) <= 80),
  lease_expires_at timestamptz,
  payload         jsonb not null default '{}'::jsonb,
  last_error_code text check (char_length(last_error_code) <= 80),
  last_error_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists tenant_jobs_runnable on public.tenant_jobs (run_after, id) where status in ('pending', 'retry_scheduled', 'running');
create index if not exists tenant_jobs_household on public.tenant_jobs (household_id, created_at desc);

-- Periodic per-household maintenance state (hourly rollups, platform synchronisation). One row per
-- tenant; next_attempt_at implements per-tenant back-off, so one failing or slow household cannot starve
-- the others (the worker visits tenants oldest-first, bounded per pass).
create table if not exists public.tenant_maintenance (
  household_id          uuid primary key references public.households(id) on delete restrict,
  last_rollup_at        timestamptz,
  last_rollup_status    text check (last_rollup_status in ('ok', 'failed', 'partial')),
  last_rollup_items     int,
  last_sync_at          timestamptz,
  last_sync_status      text check (last_sync_status in ('ok', 'failed', 'stale_ignored')),
  last_sync_version     bigint,
  consecutive_failures  int not null default 0,
  next_attempt_at       timestamptz not null default now(),
  last_error_code       text check (char_length(last_error_code) <= 80),
  updated_at            timestamptz not null default now()
);

-- ================================================================ 4. encrypted tenant credentials
-- Passwords of the per-household logins, encrypted by the application (AES-256-GCM, key from
-- TENANT_SECRET_KEYS outside the database and the repository; key_id selects the key version). The
-- database never sees a plaintext password: PostgreSQL stores SCRAM verifiers for the logins.
create table if not exists public.tenant_credentials (
  id            bigserial primary key,
  household_id  uuid not null references public.tenant_databases(household_id) on delete restrict,
  purpose       text not null check (purpose in ('runtime', 'maintenance')),
  login         text not null,
  version       int not null check (version >= 1),
  key_id        text not null check (key_id ~ '^[a-z0-9]{1,16}$'),
  iv            bytea not null check (octet_length(iv) = 12),
  ciphertext    bytea not null check (octet_length(ciphertext) between 16 and 512),
  tag           bytea not null check (octet_length(tag) = 16),
  created_at    timestamptz not null default now(),
  verified_at   timestamptz,
  retired_at    timestamptz,
  unique (household_id, purpose, version)
);
create unique index if not exists tenant_credentials_one_live on public.tenant_credentials (household_id, purpose) where retired_at is null;

-- ================================================================ 5. device assignment generation
-- Increases on every change of a device's household or state. Telemetry, commands and acknowledgements
-- are accepted by a household database only for the CURRENT generation, so a device moved to another
-- household cannot write into, or receive commands from, its former household.
alter table public.devices add column if not exists assignment_generation bigint not null default 0;
update public.devices set assignment_generation = 1 where assignment_generation = 0 and household_id is not null;

create or replace function public.devices_assignment_generation() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    new.assignment_generation := case when new.household_id is not null then 1 else 0 end;
  elsif new.household_id is distinct from old.household_id or new.state is distinct from old.state then
    new.assignment_generation := old.assignment_generation + 1;
  else
    new.assignment_generation := old.assignment_generation;   -- never set by callers
  end if;
  return new;
end $$;
drop trigger if exists devices_assignment_generation on public.devices;
create trigger devices_assignment_generation before insert or update on public.devices
  for each row execute function public.devices_assignment_generation();

-- Outbox: an assignment change is committed here first (authoritative, fail-closed routing), and the
-- household database follow-up (attach the device / release it and expire its pending commands) is
-- queued IN THE SAME TRANSACTION. The worker and the router apply it idempotently.
create or replace function public.devices_tenant_outbox() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (select mode from public.tenancy_settings) <> 'database' then return null; end if;
  if tg_op = 'UPDATE' and old.household_id is not null and old.household_id is distinct from new.household_id
     and exists (select 1 from public.tenant_databases t where t.household_id = old.household_id) then
    insert into public.tenant_jobs (household_id, kind, idempotency_key, payload)
    values (old.household_id, 'device_release', 'release:' || new.id || ':' || new.assignment_generation,
            jsonb_build_object('deviceId', new.id, 'generation', new.assignment_generation, 'releasedAt', now()))
    on conflict (idempotency_key) do nothing;
  end if;
  if new.household_id is not null and (tg_op = 'INSERT' or old.household_id is distinct from new.household_id or old.state is distinct from new.state)
     and new.state = 'active' and exists (select 1 from public.tenant_databases t where t.household_id = new.household_id) then
    insert into public.tenant_jobs (household_id, kind, idempotency_key, payload)
    values (new.household_id, 'device_attach', 'attach:' || new.id || ':' || new.assignment_generation,
            jsonb_build_object('deviceId', new.id, 'generation', new.assignment_generation))
    on conflict (idempotency_key) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists devices_tenant_outbox on public.devices;
create trigger devices_tenant_outbox after insert or update of household_id, state on public.devices
  for each row execute function public.devices_tenant_outbox();

-- ================================================================ 6. household lifecycle hooks
-- New household in database mode: register its tenant (status pending) and queue provisioning, in the
-- same transaction as create_household(). The web application never creates databases.
create or replace function public.households_tenant_register() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.tenancy_settings; n text;
begin
  select * into s from public.tenancy_settings;
  if s.mode <> 'database' then return null; end if;
  n := public.tenant_database_name(new.id, s.name_prefix);
  insert into public.tenant_databases (household_id, database_name, owner_role, runtime_login, maintenance_login, is_test)
  values (new.id, n, n || '_o', n, n || '_m', s.name_prefix = 'jk_tt')
  on conflict (household_id) do nothing;
  insert into public.tenant_jobs (household_id, kind, idempotency_key) values (new.id, 'provision', 'provision:' || new.id)
  on conflict (idempotency_key) do nothing;
  return null;
end $$;
drop trigger if exists households_tenant_register on public.households;
create trigger households_tenant_register after insert on public.households
  for each row execute function public.households_tenant_register();

-- Archival keeps the household database (history is retained); routing for members stops because the
-- household has no members, and the registry records the archival. Never drops a database.
create or replace function public.households_tenant_archive() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    update public.tenant_databases set status = 'archived', archived_at = new.archived_at, updated_at = now()
     where household_id = new.id and status in ('ready', 'upgrade_required');
  end if;
  return null;
end $$;
drop trigger if exists households_tenant_archive on public.households;
create trigger households_tenant_archive after update of archived_at on public.households
  for each row execute function public.households_tenant_archive();

-- ================================================================ 7. platform projections (aggregates only)
-- Written ONLY by the synchronisation worker from each household database's jk_tenant.platform_snapshot().
-- Replace-by-key: a snapshot replaces the household's rows for its window, and only when its version is
-- newer than the stored one (retries and out-of-order deliveries cannot double count). No sensor values,
-- people, per-person acknowledgements, command history, subscriptions or credentials.
create table if not exists public.platform_tenant_snapshots (
  household_id   uuid primary key references public.households(id) on delete restrict,
  version        bigint not null check (version > 0),
  source_database text not null,
  schema_version int,
  generated_at   timestamptz not null,
  synced_at      timestamptz not null default now(),
  window_from    timestamptz not null,
  summary        jsonb not null default '{}'::jsonb
);
create table if not exists public.platform_tenant_hours (
  household_id uuid not null, device_id uuid not null, hour_start timestamptz not null,
  readings int not null, valid_gas int not null, device_test int not null,
  first_t double precision not null, last_t double precision not null, last_ok boolean not null,
  connected_s double precision not null, monitored_s double precision not null, gaps jsonb not null default '[]'::jsonb,
  evidence_window_s int not null, version bigint not null,
  primary key (household_id, device_id, hour_start)
);
create index if not exists platform_tenant_hours_time on public.platform_tenant_hours (hour_start);
create table if not exists public.platform_tenant_incidents (
  household_id uuid not null, day_ist date not null, provenance text not null, severity text not null, type text not null,
  active int not null, incidents int not null, version bigint not null,
  primary key (household_id, day_ist, provenance, severity, type)
);
create table if not exists public.platform_tenant_ack_delays (
  household_id uuid not null, day_ist date not null, incidents int not null, delays_s numeric[] not null default '{}',
  version bigint not null, primary key (household_id, day_ist)
);
create table if not exists public.platform_tenant_notifications (
  household_id uuid not null, day_ist date not null, channel text not null, status text not null, reason text not null default '',
  provenance text not null default '', n int not null, version bigint not null,
  primary key (household_id, day_ist, channel, status, reason, provenance)
);

-- ================================================================ 8. RLS and grants
alter table public.tenancy_settings enable row level security;
alter table public.tenant_databases enable row level security;
alter table public.tenant_jobs enable row level security;
alter table public.tenant_credentials enable row level security;
alter table public.tenant_maintenance enable row level security;
alter table public.platform_tenant_snapshots enable row level security;
alter table public.platform_tenant_hours enable row level security;
alter table public.platform_tenant_incidents enable row level security;
alter table public.platform_tenant_ack_delays enable row level security;
alter table public.platform_tenant_notifications enable row level security;
revoke all on public.tenancy_settings, public.tenant_databases, public.tenant_jobs, public.tenant_credentials, public.tenant_maintenance,
  public.platform_tenant_snapshots, public.platform_tenant_hours, public.platform_tenant_incidents,
  public.platform_tenant_ack_delays, public.platform_tenant_notifications from public, anon, authenticated;

-- web runtime (jk_service): read the mode and the routing entry, read ONLY runtime credentials (never
-- maintenance ones), no writes to the registry, no job execution.
grant select on public.tenancy_settings, public.tenant_databases, public.tenant_maintenance to jk_service;
grant select (household_id, purpose, login, version, key_id, iv, ciphertext, tag, retired_at) on public.tenant_credentials to jk_service;
drop policy if exists tenancy_settings_jk_service on public.tenancy_settings;
create policy tenancy_settings_jk_service on public.tenancy_settings for select to jk_service using (true);
drop policy if exists tenant_databases_jk_service on public.tenant_databases;
create policy tenant_databases_jk_service on public.tenant_databases for select to jk_service using (true);
drop policy if exists tenant_maintenance_jk_service on public.tenant_maintenance;
create policy tenant_maintenance_jk_service on public.tenant_maintenance for select to jk_service using (true);
drop policy if exists tenant_credentials_jk_service on public.tenant_credentials;
create policy tenant_credentials_jk_service on public.tenant_credentials for select to jk_service using (purpose = 'runtime');

-- maintenance worker (jk_maintenance): jobs other than provisioning, maintenance credentials only,
-- write projections.
grant select on public.tenancy_settings, public.tenant_databases to jk_maintenance;
grant update (status, schema_version, last_error_code, last_error_at, updated_at) on public.tenant_databases to jk_maintenance;
grant select (household_id, purpose, login, version, key_id, iv, ciphertext, tag, retired_at) on public.tenant_credentials to jk_maintenance;
grant select, insert, update on public.tenant_jobs, public.tenant_maintenance to jk_maintenance;
grant usage on sequence public.tenant_jobs_id_seq to jk_maintenance;
grant select, insert, update, delete on public.platform_tenant_snapshots, public.platform_tenant_hours, public.platform_tenant_incidents,
  public.platform_tenant_ack_delays, public.platform_tenant_notifications to jk_maintenance;
grant select (id, archived_at, is_demonstration) on public.households to jk_maintenance;
-- device facts needed to attach a device to its household database (no credentials, no pairing codes)
grant select (id, serial, household_id, kind, state, name, firmware_version, valve_hardware_validated, paired_at, assignment_generation)
  on public.devices to jk_maintenance;
drop policy if exists devices_jk_maintenance_read on public.devices;
create policy devices_jk_maintenance_read on public.devices for select to jk_maintenance using (true);
-- (households already has the jk_maintenance policy from migration 0011)
do $$ declare t text; begin
  foreach t in array array['tenancy_settings', 'tenant_databases', 'tenant_maintenance', 'platform_tenant_snapshots', 'platform_tenant_hours', 'platform_tenant_incidents',
                           'platform_tenant_ack_delays', 'platform_tenant_notifications'] loop
    execute format('drop policy if exists %I on public.%I', t || '_jk_maintenance', t);
    execute format('create policy %I on public.%I for all to jk_maintenance using (true) with check (true)', t || '_jk_maintenance', t);
  end loop;
end $$;
drop policy if exists tenant_credentials_jk_maintenance on public.tenant_credentials;
create policy tenant_credentials_jk_maintenance on public.tenant_credentials for select to jk_maintenance using (purpose = 'maintenance');
drop policy if exists tenant_jobs_jk_maintenance on public.tenant_jobs;
create policy tenant_jobs_jk_maintenance on public.tenant_jobs for all to jk_maintenance
  using (kind <> 'provision') with check (kind <> 'provision');

-- provisioning (jk_provisioning, assumed only by the dedicated provisioner login, never by the web app)
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'jk_provisioning') then
    create role jk_provisioning nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication;
  end if;
end $$;
alter role jk_provisioning nologin nosuperuser nocreatedb nocreaterole nobypassrls noreplication;
grant usage on schema public to jk_provisioning;
grant select on public.tenancy_settings to jk_provisioning;
grant select, insert, update on public.tenant_databases, public.tenant_credentials, public.tenant_jobs to jk_provisioning;
grant usage on all sequences in schema public to jk_provisioning;
grant select (id, archived_at) on public.households to jk_provisioning;
grant insert on public.audit_logs to jk_provisioning;
do $$ declare t text; begin
  foreach t in array array['tenancy_settings', 'tenant_databases', 'tenant_credentials', 'tenant_jobs', 'households'] loop
    execute format('drop policy if exists %I on public.%I', t || '_jk_provisioning', t);
    execute format('create policy %I on public.%I for all to jk_provisioning using (true) with check (true)', t || '_jk_provisioning', t);
  end loop;
end $$;
drop policy if exists audit_logs_jk_provisioning_insert on public.audit_logs;
create policy audit_logs_jk_provisioning_insert on public.audit_logs for insert to jk_provisioning with check (true);
comment on role jk_provisioning is 'Jaagruthi Kaavalu Phase 4.5: control-plane access of the household-database provisioner (registry, credentials, provisioning jobs). Never granted to the web application.';

revoke execute on function public.tenant_database_name(uuid, text), public.devices_assignment_generation(), public.devices_tenant_outbox(),
  public.households_tenant_register(), public.households_tenant_archive() from public, anon;
grant execute on function public.tenant_database_name(uuid, text) to jk_service, jk_maintenance, jk_provisioning;
