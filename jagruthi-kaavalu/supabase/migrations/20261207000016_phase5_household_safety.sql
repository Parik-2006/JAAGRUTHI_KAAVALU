-- Jaagruthi Kaavalu — Phase 5: household safety experience.
--
-- Forward-only and non-destructive: adds one household-owned table (incident_responses), retry
-- columns on notification_logs, two personal notification-category preferences, and narrow
-- SECURITY DEFINER read functions that return COUNTS only.
--
-- Ownership (Phase 4.5 matrix):
--   incident_responses        household data  -> shared mode: here; database mode: the household
--                                                database (supabase/tenant/0002_phase5_incident_responses.sql).
--                                                In database mode this control-plane copy stays empty
--                                                (jk_service privileges are revoked like the other
--                                                household-data tables by applyServiceModePrivileges).
--   notification_logs columns household data  -> same split.
--   user_preferences columns  person data     -> control plane only.
--   checklist / practice completion: stored as tutorial_progress rows with the keys
--                                                'checklist.<item>' and 'practice.<scenario>' (person data,
--                                                control plane; no new table).

-- ================================================================ 1. family incident responses
-- Append-only. A member's CURRENT self-reported status is their latest row for the incident.
-- 'outside' and 'needs_assistance' are self-reports: they prove nothing about location or about
-- emergency services having been contacted. Acknowledgement stays in alert_acknowledgements.
create table if not exists public.incident_responses (
  id bigserial primary key,
  alert_id uuid not null references public.alert_events(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null check (status in ('outside', 'needs_assistance')),
  is_simulation boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists incident_responses_alert_user on public.incident_responses (alert_id, user_id, created_at desc);
create index if not exists incident_responses_household_time on public.incident_responses (household_id, created_at desc);

alter table public.incident_responses enable row level security;
revoke all on public.incident_responses from public;
grant select on public.incident_responses to authenticated;
drop policy if exists incident_responses_read on public.incident_responses;
-- Household members see their household's responses (coordination is the purpose); system
-- administrators do NOT (no platform-level access to family emergency responses).
create policy incident_responses_read on public.incident_responses for select to authenticated
  using (household_id = (select public.current_household_id()));

-- jk_service is granted household-data access only in shared mode: in database mode it was revoked
-- from the control plane's household-data tables (Phase 4.5) and must stay revoked after this migration.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jk_service') and not public.tenancy_is_database() then
    grant select, insert on public.incident_responses to jk_service;
    grant usage on sequence public.incident_responses_id_seq to jk_service;
    execute 'drop policy if exists incident_responses_jk_service on public.incident_responses';
    execute 'create policy incident_responses_jk_service on public.incident_responses for all to jk_service using (true) with check (true)';
  end if;
end $$;

-- Records "I have seen this" plus, optionally, a self-reported status. Returns 'recorded' or
-- 'unchanged' (the same status as the member's current one is not stored twice).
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
grant execute on function public.record_incident_response(uuid, text) to authenticated;

-- The household timeline gains self-reported responses (security_invoker: RLS of the caller applies).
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

-- ================================================================ 2. bounded push retries
-- Status values are unchanged (Phase 3/4 analytics and Phase 4.5 projections count sent / failed /
-- skipped). A push that failed transiently stays 'queued' with next_attempt_at set; after the last
-- attempt it becomes 'failed'. 'sent' means ACCEPTED BY THE PUSH SERVICE, never "displayed" or "seen".
alter table public.notification_logs add column if not exists attempts int not null default 0;
alter table public.notification_logs add column if not exists next_attempt_at timestamptz;
alter table public.notification_logs add column if not exists last_attempt_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'notification_logs_attempts_range') then
    alter table public.notification_logs add constraint notification_logs_attempts_range check (attempts between 0 and 10);
  end if;
end $$;
create index if not exists notification_logs_retry_due on public.notification_logs (next_attempt_at)
  where status = 'queued' and next_attempt_at is not null;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jk_service') and not public.tenancy_is_database() then
    grant update (status, detail, attempts, next_attempt_at, last_attempt_at) on public.notification_logs to jk_service;
  end if;
end $$;

-- ================================================================ 3. notification category preferences
-- Apply to NON-CRITICAL categories only. Possible-leak and sensor-fault warnings are always attempted
-- (subject to notify_push, browser permission and the operating system, which this cannot override).
alter table public.user_preferences add column if not exists notify_info boolean not null default true;
alter table public.user_preferences add column if not exists notify_connectivity boolean not null default true;

-- ================================================================ 4. readiness counts
-- Counts only, for a member of the household. No endpoints, keys, names or per-person rows.
create or replace function public.household_readiness(p_household uuid, p_checklist_items int)
returns table (members int, members_with_push int, members_checklist_complete int, members_practised int, practice_completions int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_household is null or not public.is_household_member(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  return query
  with m as (select hm.user_id from public.household_members hm where hm.household_id = p_household)
  select
    (select count(*)::int from m),
    (select count(*)::int from m where exists (select 1 from public.notification_subscriptions s where s.user_id = m.user_id and s.revoked_at is null)),
    (select count(*)::int from m where (select count(*) from public.tutorial_progress t where t.user_id = m.user_id
        and t.tour_key like 'checklist.%' and t.completed_at is not null) >= greatest(p_checklist_items, 1)),
    (select count(*)::int from m where exists (select 1 from public.tutorial_progress t where t.user_id = m.user_id
        and t.tour_key like 'practice.%' and t.completed_at is not null)),
    (select count(*)::int from public.tutorial_progress t join m on m.user_id = t.user_id
        where t.tour_key like 'practice.%' and t.completed_at is not null);
end $$;
revoke execute on function public.household_readiness(uuid, int) from public;
grant execute on function public.household_readiness(uuid, int) to authenticated;

-- Platform aggregate for system administrators: counts across the platform, no household identities.
create or replace function public.platform_safety_readiness()
returns table (users_with_push int, active_subscriptions int, users_practised int, practice_completions int, users_checklist_started int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_system_admin() then perform public.raise_app('FORBIDDEN'); end if;
  return query select
    (select count(distinct s.user_id)::int from public.notification_subscriptions s where s.revoked_at is null),
    (select count(*)::int from public.notification_subscriptions s where s.revoked_at is null),
    (select count(distinct t.user_id)::int from public.tutorial_progress t where t.tour_key like 'practice.%' and t.completed_at is not null),
    (select count(*)::int from public.tutorial_progress t where t.tour_key like 'practice.%' and t.completed_at is not null),
    (select count(distinct t.user_id)::int from public.tutorial_progress t where t.tour_key like 'checklist.%' and t.completed_at is not null);
end $$;
revoke execute on function public.platform_safety_readiness() from public;
grant execute on function public.platform_safety_readiness() to authenticated;
