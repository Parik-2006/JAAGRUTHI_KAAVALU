-- Phase 3: row-level-security performance for analytics (forward-only, same semantics).
--
-- Measured problem (scripts/bench-analytics.ts, 400k readings, role `authenticated`):
-- the 7-day household analytics took ~20 s, because policies such as
--   using (public.is_household_member(household_id) or public.is_system_admin())
-- call SECURITY DEFINER functions once PER ROW (they cannot be inlined), on every scan.
--
-- Rewrite: an account belongs to at most one household (household_members.user_id is
-- UNIQUE), so  is_household_member(h)  <=>  h = current_household_id(). Wrapping the
-- function in a scalar sub-select makes PostgreSQL evaluate it ONCE per query (InitPlan)
-- and lets the planner use the household/device indexes. Who can read what is unchanged:
-- the Phase 2 isolation and restricted-role tests run against these policies.
-- Details and EXPLAIN plans: docs/database/ANALYTICS_QUERY_DESIGN.md.

create or replace function public.current_admin_household_id() returns uuid
language sql stable security definer set search_path = public as $$
  select household_id from public.household_members where user_id = auth.uid() and role = 'admin'
$$;
revoke execute on function public.current_admin_household_id() from public, anon;
grant execute on function public.current_admin_household_id() to authenticated;

drop policy if exists readings_read on public.sensor_readings;
create policy readings_read on public.sensor_readings for select to authenticated
  using (household_id = (select public.current_household_id()) or (select public.is_system_admin()));

drop policy if exists alerts_read on public.alert_events;
create policy alerts_read on public.alert_events for select to authenticated
  using (household_id = (select public.current_household_id()) or (select public.is_system_admin()));

drop policy if exists acks_read on public.alert_acknowledgements;
create policy acks_read on public.alert_acknowledgements for select to authenticated
  using (exists (select 1 from public.alert_events e where e.id = alert_id
                 and e.household_id = (select public.current_household_id())));

drop policy if exists commands_read on public.device_commands;
create policy commands_read on public.device_commands for select to authenticated
  using (household_id = (select public.current_household_id()) or (select public.is_system_admin()));

drop policy if exists command_acks_read on public.command_acknowledgements;
create policy command_acks_read on public.command_acknowledgements for select to authenticated
  using (exists (select 1 from public.device_commands c where c.id = command_id
                 and (c.household_id = (select public.current_household_id()) or (select public.is_system_admin()))));

drop policy if exists notif_logs_read on public.notification_logs;
create policy notif_logs_read on public.notification_logs for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_system_admin())
         or household_id = (select public.current_admin_household_id()));

drop policy if exists audit_read on public.audit_logs;
create policy audit_read on public.audit_logs for select to authenticated
  using ((select public.is_system_admin()) or household_id = (select public.current_admin_household_id()));

drop policy if exists sim_readings_read on public.simulation_readings;
create policy sim_readings_read on public.simulation_readings for select to authenticated
  using (exists (select 1 from public.simulation_sessions s where s.id = session_id
                 and (s.household_id = (select public.current_household_id())
                      or (s.household_id is null and (select public.is_system_admin())))));

-- practice analytics look up the latest practice reading per device. Measured (20k practice
-- readings): top-N sort over a sequential scan 17.8 ms -> backward index scan 6.3 ms, and the
-- index lookup does not grow with practice history. The period aggregation itself still scans.
create index if not exists simulation_readings_device_time on public.simulation_readings (device_id, sampled_at);
