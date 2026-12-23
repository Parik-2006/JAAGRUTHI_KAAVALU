-- Jaagruthi Kaavalu — HOUSEHOLD (TENANT) DATABASE, version 2 (Phase 5).
--
-- Applied per household database by `npm run tenancy -- migrate` (and by the provisioner for new
-- households, BEFORE jk_tenant.bind_identity), as the household's NOLOGIN owner role. 0001 is frozen.
--
-- Adds: family incident responses (household data, next to alert_acknowledgements), bounded push-retry
-- columns on notification_logs, and the timeline rows for responses. Mirrors
-- supabase/migrations/20261207000016_phase5_household_safety.sql (shared mode). There is no
-- membership here: the tenant router re-authorises every transaction in the control plane and sets the
-- claims; the definer function checks the claimed household against this database's identity.

-- ================================================================ incident responses
create table public.incident_responses (
  id bigserial primary key,
  alert_id uuid not null references public.alert_events(id) on delete cascade,
  household_id uuid not null references public.households(id),
  user_id uuid not null,                          -- control-plane identity (no cross-database FK)
  status text not null check (status in ('outside', 'needs_assistance')),
  is_simulation boolean not null,
  created_at timestamptz not null default now()
);
create index incident_responses_alert_user on public.incident_responses (alert_id, user_id, created_at desc);
create index incident_responses_household_time on public.incident_responses (household_id, created_at desc);
alter table public.incident_responses enable row level security;
revoke all on public.incident_responses from public;
grant select on public.incident_responses to jk_tenant_user;
create policy incident_responses_member on public.incident_responses for select to jk_tenant_user
  using (household_id = (select public.current_household_id()));
grant select, insert on public.incident_responses to jk_tenant_service;
grant usage on sequence public.incident_responses_id_seq to jk_tenant_service;
create policy incident_responses_service on public.incident_responses for all to jk_tenant_service using (true) with check (true);

create or replace function public.record_incident_response(p_alert uuid, p_status text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alert_events; cur text; n int;
begin
  if p_status is null or p_status not in ('acknowledged', 'outside', 'needs_assistance') then perform public.raise_app('VALIDATION_FAILED'); end if;
  select * into a from public.alert_events where id = p_alert;
  if a.id is null or a.household_id is null or not public.is_household_member(a.household_id) then perform public.raise_app('FORBIDDEN'); end if;
  if a.status <> 'active' then perform public.raise_app('INCIDENT_NOT_ACTIVE'); end if;
  insert into public.alert_acknowledgements (alert_id, user_id) values (p_alert, auth.uid()) on conflict do nothing;
  get diagnostics n = row_count;
  if p_status = 'acknowledged' then
    if n = 0 then return 'unchanged'; end if;
    perform public.audit('alert.acknowledge', a.household_id, 'alert', p_alert::text);
    return 'recorded';
  end if;
  select r.status into cur from public.incident_responses r where r.alert_id = p_alert and r.user_id = auth.uid()
    order by r.created_at desc, r.id desc limit 1;
  if cur = p_status then return 'unchanged'; end if;
  insert into public.incident_responses (alert_id, household_id, user_id, status, is_simulation)
    values (p_alert, a.household_id, auth.uid(), p_status, a.is_simulation);
  perform public.audit('incident.response', a.household_id, 'alert', p_alert::text, jsonb_build_object('status', p_status, 'simulation', a.is_simulation));
  return 'recorded';
end $$;
revoke execute on function public.record_incident_response(uuid, text) from public;
grant execute on function public.record_incident_response(uuid, text) to jk_tenant_user;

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
    from public.alert_acknowledgements k join public.alert_events e on e.id = k.alert_id
  union all
  select r.household_id, r.created_at, 'response', r.status, r.is_simulation, r.alert_id::text
    from public.incident_responses r;

-- ================================================================ bounded push retries
alter table public.notification_logs add column attempts int not null default 0 check (attempts between 0 and 10);
alter table public.notification_logs add column next_attempt_at timestamptz;
alter table public.notification_logs add column last_attempt_at timestamptz;
create index notification_logs_retry_due on public.notification_logs (next_attempt_at) where status = 'queued' and next_attempt_at is not null;
grant update (status, detail, attempts, next_attempt_at, last_attempt_at) on public.notification_logs to jk_tenant_service;

-- ================================================================ identity binding
-- New households: bind_identity (run after all migrations) now also pins incident_responses.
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
                           'simulation_sessions', 'audit_logs', 'sensor_hourly', 'sensor_hourly_dirty', 'incident_responses'] loop
    execute format('alter table public.%I add constraint %I check (household_id is null or household_id = %L::uuid)', t, t || '_tenant_identity', p_household);
  end loop;
end $$;
revoke execute on function jk_tenant.bind_identity(uuid, text, boolean) from public;

-- Existing households (already bound before this version): pin the new table now.
do $$ declare hid uuid; begin
  select household_id into hid from jk_tenant.identity;
  if hid is not null then
    execute format('alter table public.incident_responses add constraint incident_responses_tenant_identity check (household_id is null or household_id = %L::uuid)', hid);
  end if;
end $$;

revoke execute on all functions in schema public, jk_tenant, auth from public;
