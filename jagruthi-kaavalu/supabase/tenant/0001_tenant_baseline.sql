-- Jaagruthi Kaavalu — HOUSEHOLD (TENANT) DATABASE baseline, Phase 4.5.
--
-- One PostgreSQL database per household. This file is applied by the provisioner
-- (src/lib/server/tenancy/provision.ts) inside ONE transaction, after `SET ROLE <tenant owner>`, so
-- every object below (including SECURITY DEFINER functions) is owned by that household's NOLOGIN,
-- non-superuser owner role. It is NOT a replay of supabase/migrations/0001-0013: it is a curated
-- subset derived from the verified Phase 4 schema (docs/database/HOUSEHOLD_DATABASE_SCHEMA.md lists
-- what was retained, moved, split or replaced).
--
-- Kept identical to the shared schema (same table and column names, same household_id column) so the
-- existing repository SQL, triggers, the household_timeline view and the Phase 4 hourly rollup engine
-- run unchanged on a tenant transaction. Removed: every foreign key to profiles / auth.users (people
-- live in the control plane), membership, invitations, credentials, pairing tokens, platform and
-- research functions.
--
-- Security context: there is NO membership copy here. The tenant router re-authorises every request
-- against the control plane, then sets transaction-local claims {sub, hid, hrole}. The helpers below
-- return the household id only when the claimed household equals this database's bound identity
-- (jk_tenant.identity), so a connection opened without the router's context sees nothing (RLS), and a
-- connection that claims another household sees nothing. This protects against application bugs; it
-- does not protect against a compromised application process (docs/security/CROSS_DATABASE_AUTHORIZATION.md).
--
-- Cluster-wide NOLOGIN group roles used here (created once by `npm run tenancy -- roles`):
--   jk_tenant_user     household members (RLS, SELECT + definer functions)
--   jk_tenant_service  device ingestion, alert/command processing, simulation, attach/release
--   jk_tenant_maint    hourly rollups, retention, platform snapshots
-- Group membership is cluster-wide but privileges are per database, and each tenant's logins can
-- CONNECT only to their own database (verified by tests/tenancy/isolation.test.ts).

-- Functions must never become executable by PUBLIC (PostgreSQL's default for new functions).
alter default privileges revoke execute on functions from public;
revoke all on schema public from public;
grant usage on schema public to jk_tenant_user, jk_tenant_service, jk_tenant_maint;

-- ================================================================ tenant identity and versions
create schema jk_tenant;
revoke all on schema jk_tenant from public;
grant usage on schema jk_tenant to jk_tenant_user, jk_tenant_service, jk_tenant_maint;

-- Exactly one row: which household this database belongs to. Written once by bind_identity().
create table jk_tenant.identity (
  singleton     boolean primary key default true check (singleton),
  household_id  uuid not null,
  database_name text not null check (database_name ~ '^jk_t[t]?_[0-9a-f]{16}$'),
  is_test       boolean not null default false,
  bound_at      timestamptz not null default now()
);
create or replace function jk_tenant.identity_immutable() returns trigger language plpgsql as $$
begin raise exception using message = 'TENANT_IDENTITY_IMMUTABLE', errcode = 'P0001'; end $$;
create trigger identity_immutable before update or delete on jk_tenant.identity
  for each row execute function jk_tenant.identity_immutable();

create table jk_tenant.schema_migrations (
  version    int primary key,
  name       text not null,
  checksum   text not null check (checksum ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now()
);


grant select on jk_tenant.identity, jk_tenant.schema_migrations to jk_tenant_user, jk_tenant_service, jk_tenant_maint;

create or replace function jk_tenant.hid() returns uuid
language sql stable security definer set search_path = jk_tenant, pg_temp as $$
  select household_id from jk_tenant.identity
$$;

-- ================================================================ auth helpers (claims set by the router)
create schema auth;
revoke all on schema auth from public;
grant usage on schema auth to jk_tenant_user, jk_tenant_service, jk_tenant_maint;

create or replace function auth.uid() returns uuid language sql stable set search_path = pg_catalog, pg_temp as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
$$;
create or replace function auth.claims() returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

-- ================================================================ enums (same as shared schema)
create type public.device_kind as enum ('physical', 'virtual');
create type public.device_state as enum ('unpaired', 'active', 'revoked');
create type public.reading_source as enum ('REAL', 'REAL_DURING_SOFTWARE_SIM', 'SIMULATED', 'REPLAY');
create type public.alert_type as enum ('POSSIBLE_LEAK', 'SENSOR_FAULT', 'DEVICE_OFFLINE', 'DHT_FAILURE', 'POWER_FAILURE');
create type public.alert_severity as enum ('info', 'warning', 'critical');
create type public.command_status as enum
  ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED', 'EXECUTED', 'ACKNOWLEDGED', 'FAILED', 'EXPIRED', 'UNCONFIRMED');

-- ================================================================ household anchor (one row)
-- Foreign-key anchor only. Name, lifecycle, consent and demonstration flag are authoritative in the
-- control plane and are not copied here.
create table public.households (
  id         uuid primary key,
  created_at timestamptz not null default now()
);

-- ================================================================ device history
-- Household-local history of devices that are or were assigned to this household. The control plane's
-- device registry is authoritative for identity, credentials and the CURRENT assignment; this row is
-- written by the router (attach/release) with the registry's assignment_generation, and telemetry is
-- accepted only when the generations match.
create table public.devices (
  id                       uuid primary key,
  serial                   text not null check (serial ~ '^JK-[A-Z0-9]{4,16}$'),
  household_id             uuid references public.households(id),
  kind                     public.device_kind not null,
  state                    public.device_state not null default 'active',
  name                     text not null default 'Kitchen sensor' check (char_length(name) between 1 and 40),
  firmware_version         text,
  valve_hardware_validated boolean not null default false,
  paired_at                timestamptz,
  released_at              timestamptz,
  last_seen_at             timestamptz,
  assignment_generation    bigint not null default 0 check (assignment_generation >= 0),
  created_at               timestamptz not null default now(),
  check (state <> 'active' or household_id is not null),
  check (kind = 'physical' or valve_hardware_validated = false)
);
create unique index device_one_active_kind_per_household
  on public.devices (household_id, kind) where state = 'active' and household_id is not null;

create table public.device_status (
  device_id uuid primary key references public.devices(id) on delete cascade,
  household_id uuid references public.households(id),
  boot_id text, uptime_s bigint, rssi_dbm int, system_status text,
  local_warning boolean not null default false, warming_up boolean not null default false,
  mq6_baseline int, mq2_baseline int, mq6_threshold int, mq2_threshold int,
  mq6_valid boolean, mq2_valid boolean, dht22_valid boolean,
  relay_state boolean,
  valve_reported text check (valve_reported in ('open', 'closed', 'unknown')),
  valve_mode text check (valve_mode in ('simulated', 'physical')),
  last_sequence bigint, sample_interval_ms int,
  comm_errors int not null default 0,
  updated_at timestamptz not null default now()
);

-- ================================================================ telemetry
-- session_id refers to a lab test session in the control plane (no foreign key across databases).
create table public.sensor_readings (
  id bigserial primary key,
  household_id uuid references public.households(id),
  device_id uuid not null references public.devices(id),
  session_id uuid,
  boot_id text not null check (char_length(boot_id) between 1 and 32),
  sequence_number bigint not null check (sequence_number >= 0),
  sampled_at timestamptz not null,
  received_at timestamptz not null default now(),
  mq6_adc int check (mq6_adc between 0 and 4095),
  mq2_adc int check (mq2_adc between 0 and 4095),
  temperature_celsius numeric(5,2) check (temperature_celsius between -40 and 85),
  humidity_percent numeric(5,2) check (humidity_percent between 0 and 100),
  ir_detected boolean,
  mq6_baseline int, mq2_baseline int, mq6_threshold int, mq2_threshold int,
  red_led_state boolean, green_led_state boolean, blue_led_state boolean,
  buzzer_state boolean, relay_state boolean, system_status text,
  mq6_valid boolean not null default true,
  mq2_valid boolean not null default true,
  dht22_valid boolean not null default true,
  sensor_uptime_s bigint,
  firmware_version text,
  data_source public.reading_source not null default 'REAL' check (data_source in ('REAL', 'REAL_DURING_SOFTWARE_SIM')),
  quality_flags text[] not null default '{}',
  assignment_generation bigint,
  unique (device_id, boot_id, sequence_number)
);
create index sensor_readings_device_time on public.sensor_readings (device_id, sampled_at desc);
create index sensor_readings_session on public.sensor_readings (session_id, sampled_at) where session_id is not null;

-- Readings that cannot be attributed safely (sampled before the device's current assignment in this
-- household began). Kept for inspection, never used by analytics, alerts or rollups.
create table public.telemetry_quarantine (
  id bigserial primary key,
  device_id uuid not null,
  boot_id text not null,
  sequence_number bigint not null,
  sampled_at timestamptz not null,
  received_at timestamptz not null default now(),
  reason text not null check (reason in ('before_assignment', 'generation_mismatch', 'after_release')),
  assignment_generation bigint,
  unique (device_id, boot_id, sequence_number)
);

-- ================================================================ alerts and commands
create table public.alert_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id),
  device_id uuid not null references public.devices(id),
  type public.alert_type not null,
  severity public.alert_severity not null,
  is_simulation boolean not null,
  status text not null default 'active' check (status in ('active', 'resolved')),
  started_at timestamptz not null default now(),
  resolved_at timestamptz,
  details jsonb not null default '{}'::jsonb
);
create unique index alert_one_active_per_type on public.alert_events (device_id, type) where status = 'active';
create index on public.alert_events (household_id, started_at desc);

create table public.alert_acknowledgements (
  alert_id uuid not null references public.alert_events(id) on delete cascade,
  user_id uuid not null,                          -- control-plane identity (no cross-database FK)
  acknowledged_at timestamptz not null default now(),
  primary key (alert_id, user_id)
);

create table public.device_commands (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id),
  device_id uuid not null references public.devices(id),
  command_type text not null default 'SHUT_OFF' check (command_type in ('SHUT_OFF')),
  status public.command_status not null default 'REQUESTED',
  is_simulation boolean not null,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  nonce text not null default encode(gen_random_uuid()::text::bytea, 'hex'),
  requested_by uuid,
  alert_id uuid references public.alert_events(id) on delete set null,
  attempt_count int not null default 0 check (attempt_count between 0 and 10),
  failure_reason text,
  expires_at timestamptz not null,
  requested_at timestamptz not null default now(),
  authorized_at timestamptz, queued_at timestamptz, delivered_at timestamptz,
  executed_at timestamptz, acknowledged_at timestamptz, finished_at timestamptz,
  assignment_generation bigint,
  unique (device_id, idempotency_key)
);
create unique index command_one_open_shutoff on public.device_commands (device_id)
  where command_type = 'SHUT_OFF' and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED');
create index on public.device_commands (household_id, requested_at desc);

create table public.command_acknowledgements (
  id bigserial primary key,
  command_id uuid not null references public.device_commands(id) on delete cascade,
  reported_status text not null,
  relay_state boolean,
  valve_mode text,
  accepted boolean not null,
  reject_reason text,
  received_at timestamptz not null default now()
);

create table public.notification_logs (
  id bigserial primary key,
  household_id uuid references public.households(id),
  user_id uuid,
  alert_id uuid references public.alert_events(id) on delete cascade,
  channel text not null check (channel in ('in_app', 'push', 'email')),
  status text not null check (status in ('queued', 'sent', 'failed', 'skipped')),
  detail text,
  created_at timestamptz not null default now(),
  unique (alert_id, user_id, channel)
);

-- ================================================================ practice (simulation)
create table public.simulation_sessions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id),
  device_id uuid not null references public.devices(id),
  mode text not null check (mode in ('synthetic', 'replay', 'practice')),
  scenario text not null,
  seed int not null default 42,
  speed numeric(4,1) not null default 1 check (speed between 0.5 and 20),
  status text not null default 'running' check (status in ('running', 'paused', 'stopped', 'completed')),
  step int not null default 0,
  state jsonb not null default '{}'::jsonb,
  created_by uuid not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  last_tick_at timestamptz not null default now()
);
create unique index sim_one_running_per_device on public.simulation_sessions (device_id) where status in ('running', 'paused');

create table public.simulation_readings (
  id bigserial primary key,
  session_id uuid not null references public.simulation_sessions(id) on delete cascade,
  device_id uuid not null references public.devices(id),
  step int not null,
  sampled_at timestamptz not null,
  mq6_adc int, mq2_adc int,
  temperature_celsius numeric(5,2), humidity_percent numeric(5,2),
  ir_detected boolean,
  mq6_valid boolean not null default true, mq2_valid boolean not null default true, dht22_valid boolean not null default true,
  warning boolean not null default false,
  data_source public.reading_source not null check (data_source in ('SIMULATED', 'REPLAY')),
  unique (session_id, step)
);
create index simulation_readings_device_time on public.simulation_readings (device_id, sampled_at);

create table public.simulation_events (
  id bigserial primary key,
  session_id uuid not null references public.simulation_sessions(id) on delete cascade,
  step int not null,
  kind text not null,
  message text not null,
  created_at timestamptz not null default now()
);

-- ================================================================ household audit (append-only)
create table public.audit_logs (
  id bigserial primary key,
  actor_id uuid,
  actor_type text not null check (actor_type in ('user', 'device', 'system')),
  household_id uuid references public.households(id),
  action text not null,
  target_type text,
  target_id text,
  outcome text not null default 'ok' check (outcome in ('ok', 'rejected')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index on public.audit_logs (created_at desc);
create index on public.audit_logs (household_id, created_at desc);

-- ================================================================ helpers
create or replace function public.raise_app(code text) returns void language plpgsql set search_path = pg_catalog, pg_temp as $$
begin raise exception using message = code, errcode = 'P0001'; end $$;

-- The household id of the request, only if the router's claim names THIS database's household.
create or replace function public.current_household_id() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select i.household_id from jk_tenant.identity i
   where i.household_id = nullif(auth.claims() ->> 'hid', '')::uuid and auth.uid() is not null
$$;
create or replace function public.current_admin_household_id() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select public.current_household_id() where auth.claims() ->> 'hrole' = 'admin'
$$;
create or replace function public.is_household_member(hid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select hid is not null and hid = public.current_household_id()
$$;
create or replace function public.is_household_admin(hid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select hid is not null and hid = public.current_admin_household_id()
$$;
-- Platform operators never read a household database through the user path.
create or replace function public.is_system_admin() returns boolean language sql immutable set search_path = pg_catalog, pg_temp as $$
  select false
$$;

create or replace function public.audit(p_action text, p_household uuid, p_target_type text,
                                        p_target_id text, p_details jsonb default '{}', p_outcome text default 'ok')
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details, outcome)
  values (auth.uid(), case when auth.uid() is null then 'system' else 'user' end,
          p_household, p_action, p_target_type, p_target_id, coalesce(p_details, '{}'), p_outcome)
$$;

create or replace function public.household_ref(p_id uuid) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_id is null then null else 'H-' || left(encode(sha256(convert_to(p_id::text, 'UTF8')), 'hex'), 8) end
$$;

create or replace function public.alert_provenance(p_is_simulation boolean, p_details jsonb) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_is_simulation then 'practice'
              when coalesce((p_details ->> 'software_simulation')::boolean, false) then 'test_mode' else 'real' end
$$;

-- ================================================================ integrity triggers (same rules as shared)
create or replace function public.enforce_reading_device_kind() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare k public.device_kind;
begin
  select kind into k from public.devices where id = new.device_id;
  if tg_table_name = 'sensor_readings' and k <> 'physical' then perform public.raise_app('SIMULATION_ISOLATION'); end if;
  if tg_table_name = 'simulation_readings' and k <> 'virtual' then perform public.raise_app('SIMULATION_ISOLATION'); end if;
  return new;
end $$;
create trigger sensor_readings_physical_only before insert on public.sensor_readings
  for each row execute function public.enforce_reading_device_kind();
create trigger simulation_readings_virtual_only before insert on public.simulation_readings
  for each row execute function public.enforce_reading_device_kind();

create or replace function public.enforce_sim_flag() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare k public.device_kind;
begin
  select kind into k from public.devices where id = new.device_id;
  if new.is_simulation <> (k = 'virtual') then perform public.raise_app('SIMULATION_ISOLATION'); end if;
  return new;
end $$;
create trigger device_commands_sim_flag before insert or update of device_id, is_simulation on public.device_commands
  for each row execute function public.enforce_sim_flag();
create trigger alert_events_sim_flag before insert or update of device_id, is_simulation on public.alert_events
  for each row execute function public.enforce_sim_flag();

create or replace function public.enforce_sim_session_device() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.devices where id = new.device_id and kind = 'virtual') then
    perform public.raise_app('SIMULATION_ISOLATION');
  end if;
  return new;
end $$;
create trigger simulation_sessions_virtual_only before insert on public.simulation_sessions
  for each row execute function public.enforce_sim_session_device();

create or replace function public.enforce_command_transition() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare ok boolean;
begin
  if new.status = old.status then return new; end if;
  ok := case old.status
    when 'REQUESTED'  then new.status in ('AUTHORIZED', 'FAILED', 'EXPIRED')
    when 'AUTHORIZED' then new.status in ('QUEUED', 'FAILED', 'EXPIRED')
    when 'QUEUED'     then new.status in ('DELIVERED', 'FAILED', 'EXPIRED')
    when 'DELIVERED'  then new.status in ('EXECUTED', 'FAILED', 'EXPIRED', 'UNCONFIRMED', 'QUEUED')
    when 'EXECUTED'   then new.status in ('ACKNOWLEDGED')
    when 'UNCONFIRMED' then new.status in ('EXECUTED', 'FAILED')
    else false end;
  if not ok then perform public.raise_app('INVALID_COMMAND_TRANSITION'); end if;
  return new;
end $$;
create trigger device_commands_transition before update of status on public.device_commands
  for each row execute function public.enforce_command_transition();

-- Commands and alerts belong to the household their device belongs to at that moment, and a command
-- is only created for the device's CURRENT assignment generation.
create or replace function public.enforce_device_household() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare dh uuid;
begin
  select household_id into dh from public.devices where id = new.device_id;
  if new.household_id is distinct from dh then perform public.raise_app('HOUSEHOLD_MISMATCH'); end if;
  return new;
end $$;
create trigger device_commands_tenant before insert on public.device_commands
  for each row execute function public.enforce_device_household();
create trigger alert_events_tenant before insert on public.alert_events
  for each row execute function public.enforce_device_household();

create or replace function public.audit_logs_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_setting('jk.audit_retention', true) = 'on' then return coalesce(new, old); end if;
  raise exception using message = 'AUDIT_IMMUTABLE', errcode = 'P0001';
end $$;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function public.audit_logs_append_only();

-- ================================================================ member actions (definer, claim-checked)
create or replace function public.acknowledge_alert(p_alert uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare hid uuid;
begin
  select household_id into hid from public.alert_events where id = p_alert;
  if hid is null or not public.is_household_member(hid) then perform public.raise_app('FORBIDDEN'); end if;
  insert into public.alert_acknowledgements (alert_id, user_id) values (p_alert, auth.uid()) on conflict do nothing;
  perform public.audit('alert.acknowledge', hid, 'alert', p_alert::text);
end $$;

-- Same idempotent semantics as the shared function. p_generation is the device's CURRENT assignment
-- generation according to the control plane (verified by the router in the same request); a command is
-- refused when this household's device history is for an older assignment.
create or replace function public.request_shutoff(p_device uuid, p_idempotency_key text, p_alert uuid default null, p_generation bigint default null)
returns public.device_commands
language plpgsql security definer set search_path = public, pg_temp as $$
declare dev public.devices; cmd public.device_commands;
begin
  select * into dev from public.devices where id = p_device;
  if dev.id is null or dev.household_id is null or dev.state <> 'active' or not public.is_household_member(dev.household_id)
     or (p_generation is not null and dev.assignment_generation <> p_generation) then
    perform public.raise_app('FORBIDDEN');
  end if;
  perform 1 from public.devices where id = p_device for update;
  update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = 'expired'
    where device_id = p_device and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED') and expires_at <= now();
  select * into cmd from public.device_commands where device_id = p_device and idempotency_key = p_idempotency_key;
  if cmd.id is not null then return cmd; end if;
  select * into cmd from public.device_commands
    where device_id = p_device and command_type = 'SHUT_OFF' and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED');
  if cmd.id is not null then return cmd; end if;
  insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, requested_by, alert_id, expires_at, assignment_generation)
    values (dev.household_id, p_device, dev.kind = 'virtual', p_idempotency_key, auth.uid(), p_alert, now() + interval '2 minutes', dev.assignment_generation)
    returning * into cmd;
  update public.device_commands set status = 'AUTHORIZED', authorized_at = now() where id = cmd.id;
  update public.device_commands set status = 'QUEUED', queued_at = now() where id = cmd.id returning * into cmd;
  perform public.audit('command.request', dev.household_id, 'command', cmd.id::text, jsonb_build_object('simulation', cmd.is_simulation));
  return cmd;
end $$;

-- ================================================================ device attach / release (router only)
-- Upserts the household-local device history row for the CURRENT assignment (idempotent; an older
-- generation never overwrites a newer one).
create or replace function jk_tenant.attach_device(p_device uuid, p_serial text, p_kind public.device_kind, p_name text,
  p_firmware text, p_valve_validated boolean, p_paired_at timestamptz, p_generation bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare h uuid := jk_tenant.hid();
begin
  if p_generation is null or p_generation < 1 then perform public.raise_app('VALIDATION_FAILED'); end if;
  insert into public.devices as d (id, serial, household_id, kind, state, name, firmware_version, valve_hardware_validated, paired_at, assignment_generation)
  values (p_device, p_serial, h, p_kind, 'active', coalesce(nullif(trim(p_name), ''), 'Kitchen sensor'), p_firmware, coalesce(p_valve_validated, false), p_paired_at, p_generation)
  on conflict (id) do update set household_id = h, state = 'active', name = excluded.name, firmware_version = coalesce(excluded.firmware_version, d.firmware_version),
    valve_hardware_validated = excluded.valve_hardware_validated, paired_at = excluded.paired_at, released_at = null, assignment_generation = excluded.assignment_generation
  where d.assignment_generation < excluded.assignment_generation;
  insert into public.device_status (device_id, household_id) values (p_device, h) on conflict (device_id) do update set household_id = h;
end $$;

-- Marks the device released from this household (history kept) and expires its pending commands, so a
-- later reassignment can never replay them. Idempotent.
create or replace function jk_tenant.release_device(p_device uuid, p_generation bigint, p_reason text default 'device_unpaired',
  p_released_at timestamptz default null) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update public.devices set state = case when kind = 'virtual' then 'revoked'::public.device_state else 'unpaired'::public.device_state end,
         household_id = null, released_at = coalesce(released_at, p_released_at, now())
   where id = p_device and assignment_generation <= p_generation and state = 'active';
  update public.device_status set household_id = null where device_id = p_device;
  update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = left(p_reason, 60)
   where device_id = p_device and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED');
  get diagnostics n = row_count;
  -- Readings of this assignment sampled after the control plane released the device cannot be
  -- attributed to this household with confidence (an upload racing the reassignment): they are moved to
  -- quarantine, never deleted outright and never counted by analytics or rollups.
  if p_released_at is not null then
    with moved as (
      delete from public.sensor_readings r
       where r.device_id = p_device and r.assignment_generation <= p_generation and r.sampled_at > p_released_at
      returning r.device_id, r.boot_id, r.sequence_number, r.sampled_at, r.received_at, r.assignment_generation
    )
    insert into public.telemetry_quarantine (device_id, boot_id, sequence_number, sampled_at, received_at, reason, assignment_generation)
    select device_id, boot_id, sequence_number, sampled_at, received_at, 'after_release', assignment_generation from moved
    on conflict (device_id, boot_id, sequence_number) do nothing;
  end if;
  return n;
end $$;

-- ================================================================ timeline view
create or replace view public.household_timeline with (security_invoker = true) as
  select a.household_id, a.started_at as at, 'alert'::text as kind, a.type::text as code, a.is_simulation, a.id::text as ref
    from public.alert_events a
  union all
  select a.household_id, a.resolved_at, 'alert_resolved', a.type::text, a.is_simulation, a.id::text
    from public.alert_events a where a.resolved_at is not null
  union all
  select c.household_id, c.requested_at, 'command', c.status::text, c.is_simulation, c.id::text
    from public.device_commands c
  union all
  select e.household_id, k.acknowledged_at, 'acknowledgement', e.type::text, e.is_simulation, e.id::text
    from public.alert_acknowledgements k join public.alert_events e on e.id = k.alert_id;

-- ================================================================ hourly rollups
-- Sections 1-6 below are copied VERBATIM from supabase/migrations/20261202000011_phase4_hourly_rollups.sql
-- (verified Phase 4 definitions: same IST hour origin, evidence window, coverage and summary maths), so
-- raw/rollup equivalence is preserved by construction. tests/tenancy/tenant-rollups.test.ts re-runs the
-- equivalence checks inside a tenant database.
-- ================================================================ 1. evidence window
-- G in whole seconds; must equal analytics.ts evidenceWindowMs("physical", interval) / 1000
-- (max(90 s, 3 x max(10 s, 4 x interval))), capped below one day like repository.coverage().
create or replace function public.evidence_window_s(p_interval_ms int) returns int
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select least(round(greatest(90000, 3 * greatest(10000, coalesce(p_interval_ms, 2500) * 4)) / 1000.0), 86399)::int
$$;

-- ================================================================ 2. tables
create table if not exists public.sensor_hourly (
  device_id         uuid        not null references public.devices(id) on delete cascade,
  household_id      uuid        not null references public.households(id) on delete cascade,
  hour_start        timestamptz not null,
  readings          int         not null check (readings > 0),
  valid_gas         int         not null check (valid_gas between 0 and readings),
  device_test       int         not null check (device_test between 0 and readings),   -- REAL_DURING_SOFTWARE_SIM
  mq6_min int, mq6_max int, mq6_sum bigint, mq6_n int not null check (mq6_n between 0 and readings),
  mq2_min int, mq2_max int, mq2_sum bigint, mq2_n int not null check (mq2_n between 0 and readings),
  t_min numeric(5,2), t_max numeric(5,2), t_sum numeric(14,2), t_n int not null check (t_n between 0 and readings),
  h_min numeric(5,2), h_max numeric(5,2), h_sum numeric(14,2), h_n int not null check (h_n between 0 and readings),
  first_at          timestamptz not null,
  last_at           timestamptz not null,
  last_ok           boolean     not null,       -- both gas sensors valid at the hour's last reading
  evidence_window_s int         not null check (evidence_window_s > 0),
  connected_s       double precision not null check (connected_s >= 0 and connected_s <= 3600),
  monitored_s       double precision not null check (monitored_s >= 0 and monitored_s <= connected_s + 1e-6),
  gaps              jsonb       not null default '[]'::jsonb check (jsonb_typeof(gaps) = 'array'),
  aggregation_version smallint  not null default 1,
  computed_at       timestamptz not null default now(),
  primary key (device_id, household_id, hour_start),
  check (hour_start = date_bin('1 hour', hour_start, '2000-01-01 00:00:00+05:30'::timestamptz)),
  check (first_at >= hour_start and last_at >= first_at and last_at < hour_start + interval '1 hour'),
  -- a missing measurement is NULL, never 0: min/max/sum exist exactly when the count is positive
  -- with no valid measurement the statistics are NULL, never 0 (gas counts mirror the raw query:
  -- valid readings, count(*) filter (where valid); environment counts: valid non-null values)
  check (mq6_n > 0 or (mq6_min is null and mq6_max is null and mq6_sum is null)),
  check (mq2_n > 0 or (mq2_min is null and mq2_max is null and mq2_sum is null)),
  check ((t_n = 0) = (t_min is null) and (t_n = 0) = (t_sum is null)),
  check ((h_n = 0) = (h_min is null) and (h_n = 0) = (h_sum is null))
);
create index if not exists sensor_hourly_household_time on public.sensor_hourly (household_id, hour_start);
create index if not exists sensor_hourly_time on public.sensor_hourly (hour_start);

-- Hours whose summary must be (re)computed. generation increases on every new mark, so the worker
-- only removes the exact mark it processed: a reading committed during recomputation re-marks the
-- hour and is never lost. No FK to households: a household delete must not be blocked by a mark.
create table if not exists public.sensor_hourly_dirty (
  device_id       uuid        not null references public.devices(id) on delete cascade,
  household_id    uuid        not null,
  hour_start      timestamptz not null,
  generation      bigint      not null default 1,
  reason          text        not null default 'ingest' check (reason in ('ingest', 'late', 'backfill', 'reprocess', 'window_change')),
  first_marked_at timestamptz not null default now(),
  last_marked_at  timestamptz not null default now(),
  attempts        int         not null default 0,
  primary key (device_id, household_id, hour_start)
);
create index if not exists sensor_hourly_dirty_time on public.sensor_hourly_dirty (hour_start);

-- One row: backfill progress and the last maintenance outcome.
create table if not exists public.rollup_state (
  id                     smallint primary key default 1 check (id = 1),
  -- hours starting at or after this boundary were marked by the ingestion trigger from the start
  backfill_boundary      timestamptz not null,
  -- every hour in [backfill_enqueued_from, backfill_boundary) has been enqueued for backfill;
  -- '-infinity' = all history enqueued
  backfill_enqueued_from timestamptz not null,
  raw_purged_before      timestamptz,          -- raw readings older than this may have been deleted
  aggregation_version    smallint not null default 1,
  updated_at             timestamptz not null default now()
);

-- Append-only record of maintenance executions (rollup, backfill, retention, validation).
create table if not exists public.maintenance_runs (
  id          bigserial primary key,
  task        text not null check (task in ('rollup', 'backfill', 'reprocess', 'retention', 'validate')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null default 'running' check (status in ('running', 'ok', 'failed', 'dry_run')),
  items       int not null default 0,
  details     jsonb not null default '{}'::jsonb,
  error       text check (char_length(error) <= 500)
);

-- ================================================================ research extraction (consent checked by the caller)
-- Hourly, pseudonymisable research rows of THIS household: complete processed hours only, hours with any
-- device-test reading excluded, no household or person identifiers. The control plane checks the
-- household's research consent immediately before AND after calling this; the caller replaces device ids
-- with per-export salted hashes. Bounded.
create or replace function jk_tenant.research_hours(p_from timestamptz, p_to timestamptz, p_limit int default 50000)
returns table (device_id uuid, hour_start timestamptz, readings int, valid_gas int, device_test int,
  mq6_min int, mq6_max int, mq6_avg numeric, mq2_min int, mq2_max int, mq2_avg numeric,
  t_min numeric, t_max numeric, t_avg numeric, h_min numeric, h_max numeric, h_avg numeric, connected_s numeric, monitored_s numeric)
language sql stable security definer set search_path = public, pg_temp as $$
  select h.device_id, h.hour_start, h.readings, h.valid_gas, h.device_test,
         h.mq6_min, h.mq6_max, round(h.mq6_sum::numeric / nullif(h.mq6_n, 0), 1), h.mq2_min, h.mq2_max, round(h.mq2_sum::numeric / nullif(h.mq2_n, 0), 1),
         h.t_min, h.t_max, round(h.t_sum / nullif(h.t_n, 0), 2), h.h_min, h.h_max, round(h.h_sum / nullif(h.h_n, 0), 2),
         round(h.connected_s::numeric, 1), round(h.monitored_s::numeric, 1)
    from public.sensor_hourly h
   where h.hour_start >= p_from and h.hour_start < p_to
   order by h.device_id, h.hour_start
   limit least(greatest(coalesce(p_limit, 0), 0), 50000)
$$;

create index if not exists maintenance_runs_task_time on public.maintenance_runs (task, started_at desc);

insert into public.rollup_state (id, backfill_boundary, backfill_enqueued_from)
select 1, b, case when exists (select 1 from public.sensor_readings where household_id is not null) then b else '-infinity'::timestamptz end
from (select date_bin('1 hour', now(), '2000-01-01 00:00:00+05:30'::timestamptz) + interval '1 hour' as b) x
on conflict (id) do nothing;

-- ================================================================ 3. ingestion marking
-- Statement-level, so a batch marks each hour once. SECURITY DEFINER: the ingestion role needs no
-- privilege on the queue. Deliberately minimal (it runs inside the ingestion transaction that also
-- opens emergency alerts).
create or replace function public.sensor_readings_mark_dirty() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.sensor_hourly_dirty as d (device_id, household_id, hour_start, reason)
  select distinct n.device_id, n.household_id, date_bin('1 hour', n.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz),
         case when date_bin('1 hour', n.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) + interval '1 hour' <= now() then 'late' else 'ingest' end
    from new_rows n where n.household_id is not null
  on conflict (device_id, household_id, hour_start)
    do update set generation = d.generation + 1, last_marked_at = now(),
                  reason = case when d.reason = 'ingest' then excluded.reason else d.reason end;
  return null;
end $$;
drop trigger if exists sensor_readings_rollup_mark on public.sensor_readings;
create trigger sensor_readings_rollup_mark after insert on public.sensor_readings
  referencing new table as new_rows for each statement execute function public.sensor_readings_mark_dirty();

-- ================================================================ 4. the per-hour summary
-- ONE definition used by both the worker (to store rollups) and the analytics service (to
-- summarise raw hours that are not rolled up yet), so rolled-up and raw hours are identical by
-- construction. SECURITY INVOKER: RLS on sensor_readings applies to the caller.
--
-- Coverage inside an hour (docs/database/AGGREGATION_METRIC_EQUIVALENCE.md): reading t_i covers
-- [t_i, min(t_i+1, t_i + G)) clipped to [p_lo, p_hi); only pairs of readings in the same hour (and
-- inside [p_from, p_to)) are summed here. The hour's last reading is joined to the next non-empty
-- hour at query time (first_at / last_at / last_ok), so a late reading never requires
-- recomputing a neighbouring hour. Gaps are uncovered stretches of at least 1 s between such pairs.
create or replace function public.sensor_hour_summaries(p_device uuid, p_household uuid, p_from timestamptz, p_to timestamptz,
  p_window_s int, p_lo timestamptz default '-infinity', p_hi timestamptz default 'infinity')
returns table (hour_start timestamptz, readings int, valid_gas int, device_test int,
  mq6_min int, mq6_max int, mq6_sum bigint, mq6_n int, mq2_min int, mq2_max int, mq2_sum bigint, mq2_n int,
  t_min numeric, t_max numeric, t_sum numeric, t_n int, h_min numeric, h_max numeric, h_sum numeric, h_n int,
  first_at timestamptz, last_at timestamptz, last_ok boolean, connected_s double precision, monitored_s double precision, gaps jsonb)
language sql stable set search_path = public, pg_temp as $$
  with r as (
    select date_bin('1 hour', sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) hr, sampled_at,
           mq6_adc, mq2_adc, mq6_valid, mq2_valid, dht22_valid, temperature_celsius, humidity_percent, data_source,
           date_part('epoch', sampled_at) t, (mq6_valid and mq2_valid) ok,
           date_part('epoch', lead(sampled_at) over (partition by date_bin('1 hour', sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz)
                                                    order by sampled_at, id)) nxt
      from public.sensor_readings
     where device_id = p_device and household_id = p_household and sampled_at >= p_from and sampled_at < p_to
  ), w as (
    select r.*, greatest(t, date_part('epoch', p_lo)) s, least(nxt, t + p_window_s, date_part('epoch', p_hi)) e,
           greatest(t + p_window_s, date_part('epoch', p_lo)) gs, least(nxt, date_part('epoch', p_hi)) ge
      from r
  )
  select hr, count(*)::int, count(*) filter (where mq6_valid and mq2_valid)::int, count(*) filter (where data_source = 'REAL_DURING_SOFTWARE_SIM')::int,
         min(mq6_adc) filter (where mq6_valid), max(mq6_adc) filter (where mq6_valid), sum(mq6_adc) filter (where mq6_valid)::bigint,
         count(*) filter (where mq6_valid)::int,
         min(mq2_adc) filter (where mq2_valid), max(mq2_adc) filter (where mq2_valid), sum(mq2_adc) filter (where mq2_valid)::bigint,
         count(*) filter (where mq2_valid)::int,
         min(temperature_celsius) filter (where dht22_valid), max(temperature_celsius) filter (where dht22_valid),
         sum(temperature_celsius) filter (where dht22_valid), count(temperature_celsius) filter (where dht22_valid)::int,
         min(humidity_percent) filter (where dht22_valid), max(humidity_percent) filter (where dht22_valid),
         sum(humidity_percent) filter (where dht22_valid), count(humidity_percent) filter (where dht22_valid)::int,
         min(sampled_at), max(sampled_at), bool_or(ok) filter (where nxt is null),
         coalesce(sum(greatest(e - s, 0)) filter (where nxt is not null), 0),
         coalesce(sum(greatest(e - s, 0)) filter (where nxt is not null and ok), 0),
         coalesce(jsonb_agg(jsonb_build_array(gs, ge) order by gs) filter (where nxt is not null and ge - gs >= 1), '[]'::jsonb)
    from w group by hr
$$;

-- ================================================================ 5. worker
-- Processes up to p_limit complete dirty hours, oldest first. Steps (one transaction per call):
--  1. claim marks with FOR UPDATE SKIP LOCKED (a mark held by an in-flight ingestion is skipped);
--  2. recompute each claimed hour from raw in a NEW statement, so its snapshot includes every
--     reading committed before the claim; ingestion that re-marks a claimed hour waits for this
--     transaction and then re-inserts the mark (its reading is processed on the next run);
--  3. upsert summaries, delete summaries of hours that became empty, delete exactly the claimed
--     generations.
-- Hours older than raw_purged_before are never recomputed (their raw data may be gone): the mark
-- is dropped and the existing summary kept.
create or replace function public.rollup_process_batch(p_limit int default 200)
returns table (processed int, upserted int, emptied int, skipped_purged int)
language plpgsql set search_path = public, pg_temp as $$
declare
  k_dev uuid[]; k_hh uuid[]; k_hr timestamptz[]; k_gen bigint[]; k_g int[];
  purged timestamptz; n_up int := 0; n_empty int := 0; n_skip int := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 5000 then perform public.raise_app('VALIDATION_FAILED'); end if;
  select raw_purged_before into purged from public.rollup_state where id = 1;
  select array_agg(c.device_id), array_agg(c.household_id), array_agg(c.hour_start), array_agg(c.generation), array_agg(c.g)
    into k_dev, k_hh, k_hr, k_gen, k_g
    from (select d.device_id, d.household_id, d.hour_start, d.generation,
                 public.evidence_window_s((select s.sample_interval_ms from public.device_status s where s.device_id = d.device_id)) g
            from public.sensor_hourly_dirty d
           where d.hour_start + interval '1 hour' <= now()
           order by d.hour_start, d.device_id
           limit p_limit
           for update of d skip locked) c;
  if k_dev is null then
    processed := 0; upserted := 0; emptied := 0; skipped_purged := 0; return next; return;
  end if;
  update public.sensor_hourly_dirty d set attempts = d.attempts + 1
    from unnest(k_dev, k_hh, k_hr) k(dev, hh, hr) where d.device_id = k.dev and d.household_id = k.hh and d.hour_start = k.hr;

  -- recompute (new statement = new snapshot under READ COMMITTED)
  with k as (select * from unnest(k_dev, k_hh, k_hr, k_g) k(dev, hh, hr, g)
              where exists (select 1 from public.households h where h.id = k.hh)
                and (purged is null or k.hr >= date_bin('1 hour', purged, '2000-01-01 00:00:00+05:30'::timestamptz) + interval '1 hour')),
  s as (select k.dev, k.hh, k.g, x.* from k cross join lateral public.sensor_hour_summaries(k.dev, k.hh, k.hr, k.hr + interval '1 hour', k.g) x),
  up as (
    insert into public.sensor_hourly as t (device_id, household_id, hour_start, readings, valid_gas, device_test,
      mq6_min, mq6_max, mq6_sum, mq6_n, mq2_min, mq2_max, mq2_sum, mq2_n, t_min, t_max, t_sum, t_n, h_min, h_max, h_sum, h_n,
      first_at, last_at, last_ok, evidence_window_s, connected_s, monitored_s, gaps, aggregation_version, computed_at)
    select s.dev, s.hh, s.hour_start, s.readings, s.valid_gas, s.device_test, s.mq6_min, s.mq6_max, s.mq6_sum, s.mq6_n,
           s.mq2_min, s.mq2_max, s.mq2_sum, s.mq2_n, s.t_min, s.t_max, s.t_sum, s.t_n, s.h_min, s.h_max, s.h_sum, s.h_n,
           s.first_at, s.last_at, coalesce(s.last_ok, false), s.g, s.connected_s, s.monitored_s, s.gaps,
           (select aggregation_version from public.rollup_state where id = 1), now()
      from s
    on conflict (device_id, household_id, hour_start) do update set
      readings = excluded.readings, valid_gas = excluded.valid_gas, device_test = excluded.device_test,
      mq6_min = excluded.mq6_min, mq6_max = excluded.mq6_max, mq6_sum = excluded.mq6_sum, mq6_n = excluded.mq6_n,
      mq2_min = excluded.mq2_min, mq2_max = excluded.mq2_max, mq2_sum = excluded.mq2_sum, mq2_n = excluded.mq2_n,
      t_min = excluded.t_min, t_max = excluded.t_max, t_sum = excluded.t_sum, t_n = excluded.t_n,
      h_min = excluded.h_min, h_max = excluded.h_max, h_sum = excluded.h_sum, h_n = excluded.h_n,
      first_at = excluded.first_at, last_at = excluded.last_at, last_ok = excluded.last_ok,
      evidence_window_s = excluded.evidence_window_s, connected_s = excluded.connected_s, monitored_s = excluded.monitored_s,
      gaps = excluded.gaps, aggregation_version = excluded.aggregation_version, computed_at = excluded.computed_at
    returning t.device_id, t.household_id, t.hour_start
  ), gone as (
    delete from public.sensor_hourly t using k
     where t.device_id = k.dev and t.household_id = k.hh and t.hour_start = k.hr
       and not exists (select 1 from s where s.dev = k.dev and s.hh = k.hh and s.hour_start = k.hr)
    returning 1
  )
  select (select count(*) from up)::int, (select count(*) from gone)::int into n_up, n_empty;

  select count(*)::int into n_skip from unnest(k_hr) hr where purged is not null
     and hr < date_bin('1 hour', purged, '2000-01-01 00:00:00+05:30'::timestamptz) + interval '1 hour';

  -- remove exactly the claimed marks (we hold their row locks, so generation is unchanged)
  delete from public.sensor_hourly_dirty d using unnest(k_dev, k_hh, k_hr, k_gen) k(dev, hh, hr, gen)
   where d.device_id = k.dev and d.household_id = k.hh and d.hour_start = k.hr and d.generation = k.gen;

  processed := cardinality(k_dev); upserted := n_up; emptied := n_empty; skipped_purged := n_skip;
  return next;
end $$;

-- Re-marks rolled-up hours whose evidence window no longer matches the device's sample interval
-- (coverage depends on G). Bounded.
create or replace function public.rollup_mark_window_changes(p_limit int default 1000) returns int
language plpgsql set search_path = public, pg_temp as $$
declare n int;
begin
  insert into public.sensor_hourly_dirty as d (device_id, household_id, hour_start, reason)
  select h.device_id, h.household_id, h.hour_start, 'window_change'
    from public.sensor_hourly h left join public.device_status s on s.device_id = h.device_id
   where h.evidence_window_s <> public.evidence_window_s(s.sample_interval_ms)
     -- never re-mark hours whose raw readings may already be purged
     and h.hour_start >= coalesce((select date_bin('1 hour', raw_purged_before, '2000-01-01 00:00:00+05:30'::timestamptz) + interval '1 hour'
                                     from public.rollup_state where id = 1), '-infinity'::timestamptz)
   limit p_limit
  on conflict (device_id, household_id, hour_start) do update set generation = d.generation + 1, last_marked_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

-- ================================================================ 6. backfill
-- Enqueues one bounded window of pre-Phase-4 history, walking backwards from backfill_boundary.
-- Resumable (progress is the persisted backfill_enqueued_from) and idempotent (marks are upserts).
-- Readings inserted while the backfill runs are marked by the trigger, so none can be missed.
create or replace function public.rollup_backfill_enqueue(p_window interval default interval '1 day', p_dry_run boolean default false)
returns table (window_from timestamptz, window_to timestamptz, hours int, done boolean)
language plpgsql set search_path = public, pg_temp as $$
declare st public.rollup_state; w0 timestamptz; earliest timestamptz; n int;
begin
  if p_window is null or p_window < interval '1 hour' or p_window > interval '31 days' then perform public.raise_app('VALIDATION_FAILED'); end if;
  select * into st from public.rollup_state where id = 1 for update;
  if st.backfill_enqueued_from = '-infinity' then
    window_from := null; window_to := null; hours := 0; done := true; return next; return;
  end if;
  select min(sampled_at) into earliest from public.sensor_readings where household_id is not null and sampled_at < st.backfill_enqueued_from;
  if earliest is null then
    if not p_dry_run then update public.rollup_state set backfill_enqueued_from = '-infinity', updated_at = now() where id = 1; end if;
    window_from := null; window_to := st.backfill_enqueued_from; hours := 0; done := true; return next; return;
  end if;
  w0 := greatest(st.backfill_enqueued_from - p_window, date_bin('1 hour', earliest, '2000-01-01 00:00:00+05:30'::timestamptz));
  if p_dry_run then
    select count(*)::int into n from (select distinct r.device_id, r.household_id, date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) hr
      from public.sensor_readings r where r.household_id is not null and r.sampled_at >= w0 and r.sampled_at < st.backfill_enqueued_from) x
     where not exists (select 1 from public.sensor_hourly h where h.device_id = x.device_id and h.household_id = x.household_id and h.hour_start = x.hr);
  else
    -- An hour that already has a summary was recomputed from ALL its raw readings after this
    -- migration (unmarked readings all predate it), so only hours without a summary are enqueued.
    insert into public.sensor_hourly_dirty as d (device_id, household_id, hour_start, reason)
    select x.device_id, x.household_id, x.hr, 'backfill'
      from (select distinct r.device_id, r.household_id, date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) hr
              from public.sensor_readings r where r.household_id is not null and r.sampled_at >= w0 and r.sampled_at < st.backfill_enqueued_from) x
     where not exists (select 1 from public.sensor_hourly h where h.device_id = x.device_id and h.household_id = x.household_id and h.hour_start = x.hr)
    on conflict (device_id, household_id, hour_start) do update set generation = d.generation + 1, last_marked_at = now();
    get diagnostics n = row_count;
    update public.rollup_state set backfill_enqueued_from = case when w0 <= earliest then '-infinity'::timestamptz else w0 end, updated_at = now() where id = 1;
  end if;
  window_from := w0; window_to := st.backfill_enqueued_from; hours := n; done := (w0 <= earliest); return next;
end $$;

-- Controlled reprocessing of one device (or all devices) over [p_from, p_to): marks hours dirty.
create or replace function public.rollup_reprocess(p_from timestamptz, p_to timestamptz, p_device uuid default null, p_dry_run boolean default false)
returns int language plpgsql set search_path = public, pg_temp as $$
declare n int;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then perform public.raise_app('VALIDATION_FAILED'); end if;
  if p_dry_run then
    select count(*)::int into n from (select distinct device_id, household_id, date_bin('1 hour', sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz)
      from public.sensor_readings where household_id is not null and sampled_at >= p_from and sampled_at < p_to
       and (p_device is null or device_id = p_device)) x;
    return n;
  end if;
  insert into public.sensor_hourly_dirty as d (device_id, household_id, hour_start, reason)
  select distinct device_id, household_id, date_bin('1 hour', sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz), 'reprocess'
    from public.sensor_readings where household_id is not null and sampled_at >= p_from and sampled_at < p_to
     and (p_device is null or device_id = p_device)
  on conflict (device_id, household_id, hour_start) do update set generation = d.generation + 1, last_marked_at = now(), reason = 'reprocess';
  get diagnostics n = row_count;
  return n;
end $$;

-- ================================================================ 7. retention that respects rollups (tenant)
-- Same rule as the shared purge_raw_telemetry(): raw household readings are deleted only for hours that
-- are summarised and not awaiting (re)aggregation, inside history the backfill has enqueued. Lab test
-- sessions live in the control plane, so a tenant cannot see keep_high_resolution: every reading that
-- carries a session_id is KEPT (conservative replacement for the shared rule).
create or replace function public.purge_raw_telemetry(p_days int default 30, p_batch int default 50000, p_dry_run boolean default false)
returns table (eligible bigint, deleted bigint, blocked_unsummarised bigint, cutoff timestamptz)
language plpgsql set search_path = public, pg_temp as $$
declare c timestamptz; st public.rollup_state; n bigint := 0; e bigint; b bigint;
begin
  if p_days is null or p_days < 7 or p_days > 3650 or p_batch is null or p_batch < 1 or p_batch > 500000 then perform public.raise_app('VALIDATION_FAILED'); end if;
  c := now() - make_interval(days => p_days);
  select * into st from public.rollup_state where id = 1;
  select count(*) filter (where ok), count(*) filter (where not ok) into e, b from (
    select (r.household_id is null)
        or (date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) >= st.backfill_enqueued_from
            and exists (select 1 from public.sensor_hourly h where h.device_id = r.device_id and h.household_id = r.household_id
                          and h.hour_start = date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz))
            and not exists (select 1 from public.sensor_hourly_dirty d where d.device_id = r.device_id and d.household_id = r.household_id
                          and d.hour_start = date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz))) ok
      from public.sensor_readings r
     where r.sampled_at < c and r.session_id is null) x;
  if not p_dry_run and e > 0 then
    delete from public.sensor_readings where id in (
      select r.id from public.sensor_readings r
       where r.sampled_at < c and r.session_id is null
         and ((r.household_id is null)
           or (date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz) >= st.backfill_enqueued_from
               and exists (select 1 from public.sensor_hourly h where h.device_id = r.device_id and h.household_id = r.household_id
                             and h.hour_start = date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz))
               and not exists (select 1 from public.sensor_hourly_dirty d where d.device_id = r.device_id and d.household_id = r.household_id
                             and d.hour_start = date_bin('1 hour', r.sampled_at, '2000-01-01 00:00:00+05:30'::timestamptz))))
       order by r.sampled_at limit p_batch);
    get diagnostics n = row_count;
    if n > 0 then
      update public.rollup_state set raw_purged_before = greatest(coalesce(raw_purged_before, '-infinity'), c), updated_at = now() where id = 1;
    end if;
  end if;
  eligible := e; deleted := n; blocked_unsummarised := b; cutoff := c; return next;
end $$;

create or replace function public.purge_hourly_rollups(p_days int default 400, p_batch int default 50000, p_dry_run boolean default false)
returns bigint language plpgsql set search_path = public, pg_temp as $$
declare n bigint;
begin
  if p_days is null or p_days < 90 or p_days > 3650 or p_batch is null or p_batch < 1 or p_batch > 500000 then perform public.raise_app('VALIDATION_FAILED'); end if;
  if p_dry_run then
    select count(*) into n from public.sensor_hourly where hour_start < now() - make_interval(days => p_days);
    return n;
  end if;
  delete from public.sensor_hourly where ctid in (select ctid from public.sensor_hourly where hour_start < now() - make_interval(days => p_days) limit p_batch);
  get diagnostics n = row_count;
  return n;
end $$;

-- ================================================================ platform snapshot (aggregates only)
-- What the platform layer may know about this household (docs/architecture/PLATFORM_AGGREGATE_SYNC.md):
-- device connectivity state, coverage-only hourly rows (NO sensor values), daily incident counts by
-- provenance/severity/type, acknowledgement delays of real incidents (seconds, no person, no alert id),
-- daily notification outcome counts, rollup queue state and storage. Never: readings, names, members,
-- per-person acknowledgements, command history, subscription data or credentials.
create or replace function jk_tenant.platform_snapshot(p_since timestamptz) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare out jsonb; since timestamptz := greatest(coalesce(p_since, now() - interval '32 days'), now() - interval '32 days');
  -- day-based sections start at the IST midnight of `since`, so that the projection (which replaces whole
  -- IST days from that date) never receives a partial first day
  since_day timestamptz := ((since at time zone 'Asia/Kolkata')::date)::timestamp at time zone 'Asia/Kolkata';
begin
  select jsonb_build_object(
    -- microseconds of the (single) cluster clock: newer snapshots have larger versions, and unlike a
    -- sequence the value never goes backwards after a database is restored from a backup
    'version', (extract(epoch from clock_timestamp()) * 1000000)::bigint,
    'householdId', jk_tenant.hid(),
    'schemaVersion', (select max(version) from jk_tenant.schema_migrations),
    'generatedAt', now(),
    'since', date_bin('1 hour', since, '2000-01-01 00:00:00+05:30'::timestamptz),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'state', d.state, 'generation', d.assignment_generation,
        'lastSeenAt', d.last_seen_at, 'firmware', d.firmware_version, 'pairedAt', d.paired_at,
        'mq6Valid', s.mq6_valid, 'mq2Valid', s.mq2_valid, 'dhtValid', s.dht22_valid, 'sampleIntervalMs', s.sample_interval_ms,
        -- last-24-hour data-quality COUNTS (no sensor values) for the platform's device page
        'quality24h', (select jsonb_build_object('readings', count(*), 'invalidGas', count(*) filter (where not (r.mq6_valid and r.mq2_valid)),
            'invalidEnv', count(*) filter (where not r.dht22_valid),
            'sequenceGaps', count(*) filter (where exists (select 1 from unnest(r.quality_flags) f where f like 'gap_%')),
            'clockFlags', count(*) filter (where 'clock_suspect' = any(r.quality_flags) or 'time_from_uptime' = any(r.quality_flags)))
          from public.sensor_readings r where r.device_id = d.id and r.sampled_at > now() - interval '24 hours')) order by d.id)
        from public.devices d left join public.device_status s on s.device_id = d.id where d.state = 'active'), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_array(h.device_id, h.hour_start, h.readings, h.valid_gas, h.device_test,
        date_part('epoch', h.first_at), date_part('epoch', h.last_at), h.last_ok, h.connected_s, h.monitored_s, h.gaps, h.evidence_window_s) order by h.device_id, h.hour_start)
        from public.sensor_hourly h where h.hour_start >= date_bin('1 hour', since, '2000-01-01 00:00:00+05:30'::timestamptz)), '[]'::jsonb),
    'incidents', coalesce((select jsonb_agg(r) from (
        select (e.started_at at time zone 'Asia/Kolkata')::date as day, public.alert_provenance(e.is_simulation, e.details) as provenance,
               e.severity::text as severity, e.type::text as type, count(*) filter (where e.status = 'active')::int as active, count(*)::int as n
          from public.alert_events e where e.started_at >= since_day group by 1, 2, 3, 4) r), '[]'::jsonb),
    'activeIncidents', coalesce((select jsonb_agg(r) from (
        select public.alert_provenance(e.is_simulation, e.details) as provenance, count(*)::int as n
          from public.alert_events e where e.status = 'active' group by 1) r), '[]'::jsonb),
    'ackDelays', coalesce((select jsonb_agg(r) from (
        select (e.started_at at time zone 'Asia/Kolkata')::date as day,
               array_agg(round(greatest(0, date_part('epoch', (select min(k.acknowledged_at) from public.alert_acknowledgements k where k.alert_id = e.id) - e.started_at))::numeric, 1)
                         order by e.started_at) filter (where exists (select 1 from public.alert_acknowledgements k where k.alert_id = e.id)) as delays,
               count(*)::int as n
          from public.alert_events e
         where e.started_at >= since_day and public.alert_provenance(e.is_simulation, e.details) = 'real' group by 1) r), '[]'::jsonb),
    'notifications', coalesce((select jsonb_agg(r) from (
        select (l.created_at at time zone 'Asia/Kolkata')::date as day, l.channel, l.status,
               case when l.status = 'failed' then 'provider_error'
                    when l.detail ilike '%not configured%' then 'not_configured'
                    when l.detail ilike '%no subscription%' then 'no_subscription'
                    when l.detail ilike '%disabled%' then 'disabled'
                    when l.detail ilike '%simulat%' then 'practice' when l.status = 'skipped' then 'other' else null end as reason,
               public.alert_provenance(a.is_simulation, a.details) as provenance, count(*)::int as n
          from public.notification_logs l left join public.alert_events a on a.id = l.alert_id
         where l.created_at >= since_day group by 1, 2, 3, 4, 5) r), '[]'::jsonb),
    'rollup', (select jsonb_build_object('dirtyHours', (select count(*) from public.sensor_hourly_dirty),
        'oldestDirty', (select min(hour_start) from public.sensor_hourly_dirty),
        'backfillDone', st.backfill_enqueued_from = '-infinity'::timestamptz, 'rawPurgedBefore', st.raw_purged_before,
        'lastRun', (select jsonb_build_object('task', m.task, 'status', m.status, 'at', coalesce(m.finished_at, m.started_at))
                      from public.maintenance_runs m order by m.started_at desc limit 1))
        from public.rollup_state st where st.id = 1),
    'storage', jsonb_build_object('databaseBytes', pg_database_size(current_database()),
        'readingsEstimate', (select greatest(c.reltuples, 0)::bigint from pg_class c where c.oid = 'public.sensor_readings'::regclass),
        'hourlyRows', (select count(*) from public.sensor_hourly)))
  into out;
  return out;
end $$;

-- ================================================================ identity binding (provisioner, once)
-- Writes the identity row and pins every household_id column of this database to that one household
-- with literal CHECK constraints, so even the owner cannot insert another household's rows by mistake.
create or replace function jk_tenant.bind_identity(p_household uuid, p_database text, p_is_test boolean) returns void
language plpgsql set search_path = public, pg_temp as $$
declare t text;
begin
  if p_household is null then perform public.raise_app('VALIDATION_FAILED'); end if;
  if p_database <> current_database() then perform public.raise_app('TENANT_IDENTITY_MISMATCH'); end if;
  if exists (select 1 from jk_tenant.identity) then
    if (select household_id from jk_tenant.identity) <> p_household then perform public.raise_app('TENANT_IDENTITY_MISMATCH'); end if;
    return;
  end if;
  insert into jk_tenant.identity (household_id, database_name, is_test) values (p_household, p_database, coalesce(p_is_test, false));
  insert into public.households (id) values (p_household) on conflict do nothing;
  execute format('alter table public.households add constraint households_tenant_identity check (id = %L::uuid)', p_household);
  foreach t in array array['devices', 'device_status', 'sensor_readings', 'alert_events', 'device_commands', 'notification_logs',
                           'simulation_sessions', 'audit_logs', 'sensor_hourly', 'sensor_hourly_dirty'] loop
    execute format('alter table public.%I add constraint %I check (household_id is null or household_id = %L::uuid)', t, t || '_tenant_identity', p_household);
  end loop;
end $$;
revoke execute on function jk_tenant.bind_identity(uuid, text, boolean) from public;

-- ================================================================ RLS
do $$ declare t text; begin
  foreach t in array array['households', 'devices', 'device_status', 'sensor_readings', 'telemetry_quarantine', 'alert_events', 'alert_acknowledgements',
    'device_commands', 'command_acknowledgements', 'notification_logs', 'simulation_sessions', 'simulation_readings', 'simulation_events',
    'audit_logs', 'sensor_hourly', 'sensor_hourly_dirty', 'rollup_state', 'maintenance_runs'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
revoke all on all tables in schema public from public;
revoke all on all sequences in schema public from public;

-- household members: SELECT only, own household (claim must match this database's identity)
grant select on public.households, public.devices, public.device_status, public.sensor_readings, public.alert_events,
  public.alert_acknowledgements, public.device_commands, public.command_acknowledgements, public.notification_logs,
  public.simulation_sessions, public.simulation_readings, public.simulation_events, public.audit_logs,
  public.sensor_hourly, public.sensor_hourly_dirty, public.rollup_state, public.household_timeline to jk_tenant_user;
create policy households_member on public.households for select to jk_tenant_user using (id = (select public.current_household_id()));
create policy devices_member on public.devices for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy device_status_member on public.device_status for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy readings_member on public.sensor_readings for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy alerts_member on public.alert_events for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy acks_member on public.alert_acknowledgements for select to jk_tenant_user
  using (exists (select 1 from public.alert_events e where e.id = alert_id and e.household_id = (select public.current_household_id())));
create policy commands_member on public.device_commands for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy command_acks_member on public.command_acknowledgements for select to jk_tenant_user
  using (exists (select 1 from public.device_commands c where c.id = command_id and c.household_id = (select public.current_household_id())));
create policy notif_logs_member on public.notification_logs for select to jk_tenant_user
  using ((household_id = (select public.current_household_id()) and user_id = (select auth.uid()))
         or household_id = (select public.current_admin_household_id()));
create policy sim_sessions_member on public.simulation_sessions for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy sim_readings_member on public.simulation_readings for select to jk_tenant_user
  using (exists (select 1 from public.simulation_sessions s where s.id = session_id and s.household_id = (select public.current_household_id())));
create policy sim_events_member on public.simulation_events for select to jk_tenant_user
  using (exists (select 1 from public.simulation_sessions s where s.id = session_id and s.household_id = (select public.current_household_id())));
create policy audit_admin on public.audit_logs for select to jk_tenant_user using (household_id = (select public.current_admin_household_id()));
create policy sensor_hourly_member on public.sensor_hourly for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy dirty_member on public.sensor_hourly_dirty for select to jk_tenant_user using (household_id = (select public.current_household_id()));
create policy rollup_state_member on public.rollup_state for select to jk_tenant_user using ((select public.current_household_id()) is not null);
grant execute on function auth.uid(), auth.claims(), public.current_household_id(), public.current_admin_household_id(),
  public.is_household_member(uuid), public.is_household_admin(uuid), public.is_system_admin(), public.raise_app(text),
  public.household_ref(uuid), public.alert_provenance(boolean, jsonb), public.evidence_window_s(int),
  public.sensor_hour_summaries(uuid, uuid, timestamptz, timestamptz, int, timestamptz, timestamptz),
  public.acknowledge_alert(uuid), public.request_shutoff(uuid, text, uuid, bigint), jk_tenant.hid() to jk_tenant_user;

-- service paths of THIS household (device ingestion, alerts, commands, notification logs, practice runs,
-- device attach/release). Row-wide inside a database that holds only one household.
grant select, insert, update on public.devices, public.device_status, public.alert_events, public.device_commands, public.simulation_sessions to jk_tenant_service;
grant select, insert on public.sensor_readings, public.telemetry_quarantine, public.alert_acknowledgements, public.command_acknowledgements,
  public.notification_logs to jk_tenant_service;
grant select, insert, delete on public.simulation_readings, public.simulation_events to jk_tenant_service;
grant delete on public.simulation_sessions to jk_tenant_service;
grant select on public.households to jk_tenant_service;
grant insert on public.audit_logs to jk_tenant_service;
grant usage on all sequences in schema public to jk_tenant_service;
do $$ declare t text; begin
  foreach t in array array['households', 'devices', 'device_status', 'sensor_readings', 'telemetry_quarantine', 'alert_events', 'alert_acknowledgements',
    'device_commands', 'command_acknowledgements', 'notification_logs', 'simulation_sessions', 'simulation_readings', 'simulation_events'] loop
    execute format('create policy %I on public.%I for all to jk_tenant_service using (true) with check (true)', t || '_service', t);
  end loop;
end $$;
create policy audit_logs_service_insert on public.audit_logs for insert to jk_tenant_service with check (true);
grant execute on function auth.uid(), auth.claims(), public.raise_app(text), jk_tenant.hid(), public.alert_provenance(boolean, jsonb),
  jk_tenant.attach_device(uuid, text, public.device_kind, text, text, boolean, timestamptz, bigint),
  jk_tenant.release_device(uuid, bigint, text, timestamptz), public.evidence_window_s(int),
  jk_tenant.research_hours(timestamptz, timestamptz, int) to jk_tenant_service;

-- maintenance (hourly rollups, retention, platform snapshots): no people, no commands, no secrets
grant select (id) on public.households to jk_tenant_maint;
grant select (device_id, sample_interval_ms) on public.device_status to jk_tenant_maint;
grant select, delete on public.sensor_readings to jk_tenant_maint;
grant select, insert, update, delete on public.sensor_hourly, public.sensor_hourly_dirty to jk_tenant_maint;
grant select, update on public.rollup_state to jk_tenant_maint;
grant select, insert, update on public.maintenance_runs to jk_tenant_maint;
grant usage on sequence public.maintenance_runs_id_seq, public.audit_logs_id_seq to jk_tenant_maint;
grant insert on public.audit_logs to jk_tenant_maint;
do $$ declare t text; begin
  foreach t in array array['households', 'device_status', 'sensor_hourly', 'sensor_hourly_dirty', 'rollup_state', 'maintenance_runs'] loop
    execute format('create policy %I on public.%I for all to jk_tenant_maint using (true) with check (true)', t || '_maint', t);
  end loop;
end $$;
create policy readings_maint_read on public.sensor_readings for select to jk_tenant_maint using (true);
create policy readings_maint_delete on public.sensor_readings for delete to jk_tenant_maint using (sampled_at < now() - interval '7 days');
create policy audit_logs_maint_insert on public.audit_logs for insert to jk_tenant_maint with check (true);
grant execute on function public.raise_app(text), public.evidence_window_s(int), jk_tenant.hid(),
  public.sensor_hour_summaries(uuid, uuid, timestamptz, timestamptz, int, timestamptz, timestamptz),
  public.rollup_process_batch(int), public.rollup_mark_window_changes(int), public.rollup_backfill_enqueue(interval, boolean),
  public.rollup_reprocess(timestamptz, timestamptz, uuid, boolean), public.purge_raw_telemetry(int, int, boolean),
  public.purge_hourly_rollups(int, int, boolean), jk_tenant.platform_snapshot(timestamptz), public.alert_provenance(boolean, jsonb),
  -- background follow-up of device assignment changes (narrow definer functions, no table writes)
  jk_tenant.attach_device(uuid, text, public.device_kind, text, text, boolean, timestamptz, bigint),
  jk_tenant.release_device(uuid, bigint, text, timestamptz) to jk_tenant_maint;

-- Nothing in this database is executable by PUBLIC (re-asserted after all functions exist).
revoke execute on all functions in schema public, jk_tenant, auth from public;
