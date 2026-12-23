-- Jagruthi Kaavalu core schema.
-- One multi-tenant database. Every household-owned row carries household_id and is
-- protected by RLS. All state-changing operations go through SECURITY DEFINER
-- functions that check auth.uid() and lock the rows they depend on.

create extension if not exists citext;

-- ---------------------------------------------------------------- enums
create type public.system_role as enum ('user', 'system_admin');
create type public.member_role as enum ('admin', 'member');
create type public.device_kind as enum ('physical', 'virtual');
create type public.device_state as enum ('unpaired', 'active', 'revoked');
create type public.reading_source as enum ('REAL', 'REAL_DURING_SOFTWARE_SIM', 'SIMULATED', 'REPLAY');
create type public.alert_type as enum ('POSSIBLE_LEAK', 'SENSOR_FAULT', 'DEVICE_OFFLINE', 'DHT_FAILURE', 'POWER_FAILURE');
create type public.alert_severity as enum ('info', 'warning', 'critical');
create type public.command_status as enum
  ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED', 'EXECUTED', 'ACKNOWLEDGED', 'FAILED', 'EXPIRED', 'UNCONFIRMED');
create type public.invitation_status as enum ('pending', 'accepted', 'revoked', 'expired');

-- ---------------------------------------------------------------- identity
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email citext not null,
  display_name text not null default '' check (char_length(display_name) <= 80),
  system_role public.system_role not null default 'user',
  locale text not null default 'en' check (locale in ('en', 'kn', 'hi')),
  created_at timestamptz not null default now()
);

create table public.user_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  notify_push boolean not null default true,
  notify_email boolean not null default false,
  large_text boolean not null default false,
  reduced_motion boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.tutorial_progress (
  user_id uuid not null references public.profiles(id) on delete cascade,
  tour_key text not null check (tour_key ~ '^[a-z0-9_.-]{1,64}$'),
  completed_at timestamptz,
  last_step int not null default 0 check (last_step between 0 and 50),
  updated_at timestamptz not null default now(),
  primary key (user_id, tour_key)
);

-- ---------------------------------------------------------------- households
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 60),
  created_by uuid not null references public.profiles(id),
  research_consent boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.member_role not null,
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id),
  unique (user_id)                         -- an account belongs to at most one household
);
create unique index household_one_admin on public.household_members (household_id) where role = 'admin';

create table public.household_invitations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  email citext not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  token_hash text not null unique check (char_length(token_hash) = 64),
  status public.invitation_status not null default 'pending',
  invited_by uuid not null references public.profiles(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  accepted_by uuid references public.profiles(id),
  accepted_at timestamptz
);
create unique index invitation_one_pending_per_email
  on public.household_invitations (household_id, email) where status = 'pending';
create index on public.household_invitations (household_id, status);

-- ---------------------------------------------------------------- devices
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  serial text not null unique check (serial ~ '^JK-[A-Z0-9]{4,16}$'),
  household_id uuid references public.households(id) on delete set null,
  kind public.device_kind not null,
  state public.device_state not null default 'unpaired',
  name text not null default 'Kitchen sensor' check (char_length(name) between 1 and 40),
  firmware_version text,
  valve_hardware_validated boolean not null default false,
  paired_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  check (state <> 'active' or household_id is not null or kind = 'virtual'),
  check (kind = 'physical' or valve_hardware_validated = false)
);
-- one active physical and one active virtual device per household (extensible later)
create unique index device_one_active_kind_per_household
  on public.devices (household_id, kind) where state = 'active' and household_id is not null;

create table public.device_credentials (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  secret_hash text not null check (char_length(secret_hash) = 64),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index device_one_live_credential on public.device_credentials (device_id) where revoked_at is null;

create table public.device_pairing_tokens (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  code_hash text not null unique check (char_length(code_hash) = 64),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table public.pairing_attempts (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  success boolean not null,
  attempted_at timestamptz not null default now()
);
create index on public.pairing_attempts (user_id, attempted_at desc);

create table public.device_status (
  device_id uuid primary key references public.devices(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,
  boot_id text,
  uptime_s bigint,
  rssi_dbm int,
  system_status text,
  local_warning boolean not null default false,
  warming_up boolean not null default false,
  mq6_baseline int, mq2_baseline int, mq6_threshold int, mq2_threshold int,
  mq6_valid boolean, mq2_valid boolean, dht22_valid boolean,
  relay_state boolean,                -- null = not implemented / unknown
  valve_reported text check (valve_reported in ('open', 'closed', 'unknown')),
  valve_mode text check (valve_mode in ('simulated', 'physical')),
  last_sequence bigint,
  sample_interval_ms int,
  comm_errors int not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- telemetry
create table public.test_sessions (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,
  name text not null check (char_length(name) between 2 and 80),
  interval_ms int not null default 2500 check (interval_ms between 500 and 600000),
  software_leak_simulation boolean not null default false,
  notes text check (char_length(notes) <= 2000),
  keep_high_resolution boolean not null default true,
  started_by uuid not null references public.profiles(id),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- Physical-device telemetry only. Virtual/replayed data lives in simulation_readings.
create table public.sensor_readings (
  id bigserial primary key,
  household_id uuid references public.households(id) on delete set null,
  device_id uuid not null references public.devices(id) on delete cascade,
  session_id uuid references public.test_sessions(id) on delete set null,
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
  buzzer_state boolean,             -- null while buzzer is not working
  relay_state boolean,              -- null while relay is not integrated
  system_status text,
  mq6_valid boolean not null default true,
  mq2_valid boolean not null default true,
  dht22_valid boolean not null default true,
  sensor_uptime_s bigint,
  firmware_version text,
  data_source public.reading_source not null default 'REAL'
    check (data_source in ('REAL', 'REAL_DURING_SOFTWARE_SIM')),
  quality_flags text[] not null default '{}',
  unique (device_id, boot_id, sequence_number)
);
create index sensor_readings_device_time on public.sensor_readings (device_id, sampled_at desc);
create index sensor_readings_session on public.sensor_readings (session_id, sampled_at) where session_id is not null;

create table public.calibration_history (
  id bigserial primary key,
  device_id uuid not null references public.devices(id) on delete cascade,
  mq6_baseline int not null, mq2_baseline int not null,
  mq6_threshold int not null, mq2_threshold int not null,
  sample_count int not null default 20,
  source text not null default 'device' check (source in ('device', 'simulation')),
  recorded_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- alerts & commands
create table public.alert_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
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
  user_id uuid not null references public.profiles(id) on delete cascade,
  acknowledged_at timestamptz not null default now(),
  primary key (alert_id, user_id)
);

create table public.device_commands (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  command_type text not null default 'SHUT_OFF' check (command_type in ('SHUT_OFF')),
  status public.command_status not null default 'REQUESTED',
  is_simulation boolean not null,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  nonce text not null default encode(gen_random_uuid()::text::bytea, 'hex'),
  requested_by uuid references public.profiles(id) on delete set null,
  alert_id uuid references public.alert_events(id) on delete set null,
  attempt_count int not null default 0 check (attempt_count between 0 and 10),
  failure_reason text,
  expires_at timestamptz not null,
  requested_at timestamptz not null default now(),
  authorized_at timestamptz, queued_at timestamptz, delivered_at timestamptz,
  executed_at timestamptz, acknowledged_at timestamptz, finished_at timestamptz,
  unique (device_id, idempotency_key)
);
-- At most one in-flight shut-off per device: concurrent requests converge on one row.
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

-- ---------------------------------------------------------------- notifications
create table public.notification_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://'),
  p256dh text not null,
  auth_key text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_success_at timestamptz,
  failure_count int not null default 0
);

create table public.notification_logs (
  id bigserial primary key,
  household_id uuid references public.households(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  alert_id uuid references public.alert_events(id) on delete cascade,
  channel text not null check (channel in ('in_app', 'push', 'email')),
  status text not null check (status in ('queued', 'sent', 'failed', 'skipped')),
  detail text,
  created_at timestamptz not null default now(),
  unique (alert_id, user_id, channel)
);

-- ---------------------------------------------------------------- simulation (isolated)
create table public.simulation_sessions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  mode text not null check (mode in ('synthetic', 'replay', 'practice')),
  scenario text not null,
  seed int not null default 42,
  speed numeric(4,1) not null default 1 check (speed between 0.5 and 20),
  status text not null default 'running' check (status in ('running', 'paused', 'stopped', 'completed')),
  step int not null default 0,
  state jsonb not null default '{}'::jsonb,
  created_by uuid not null references public.profiles(id),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create unique index sim_one_running_per_device on public.simulation_sessions (device_id) where status in ('running', 'paused');

create table public.simulation_readings (
  id bigserial primary key,
  session_id uuid not null references public.simulation_sessions(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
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

create table public.simulation_events (
  id bigserial primary key,
  session_id uuid not null references public.simulation_sessions(id) on delete cascade,
  step int not null,
  kind text not null,
  message text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- research / AIML
create table public.experiment_labels (
  id bigserial primary key,
  session_id uuid not null references public.test_sessions(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at >= starts_at),
  label text not null check (label in ('ambient', 'software_sim_warning', 'sensor_fault', 'warmup', 'other')),
  note text,
  labelled_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table public.model_registry (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  version text not null,
  algorithm text not null,
  features jsonb not null,
  training_config jsonb not null,
  provenance jsonb not null,
  metrics jsonb not null default '{}'::jsonb,
  limitations text not null,
  created_at timestamptz not null default now(),
  unique (name, version)
);

create table public.model_predictions (
  id bigserial primary key,
  model_id uuid not null references public.model_registry(id) on delete cascade,
  device_id uuid references public.devices(id) on delete cascade,
  sampled_at timestamptz not null,
  anomaly_score double precision,
  is_anomaly boolean,
  cluster int,
  features jsonb not null default '{}'::jsonb
);
create index on public.model_predictions (model_id, sampled_at);

create table public.research_exports (
  id bigserial primary key,
  requested_by uuid not null references public.profiles(id),
  session_id uuid references public.test_sessions(id) on delete set null,
  row_count int not null,
  anonymized boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.audit_logs (
  id bigserial primary key,
  actor_id uuid,
  actor_type text not null check (actor_type in ('user', 'device', 'system')),
  household_id uuid references public.households(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  outcome text not null default 'ok' check (outcome in ('ok', 'rejected')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index on public.audit_logs (created_at desc);
create index on public.audit_logs (household_id, created_at desc);

-- Simple fixed-window rate limiter usable from serverless functions.
create table public.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start)
);
