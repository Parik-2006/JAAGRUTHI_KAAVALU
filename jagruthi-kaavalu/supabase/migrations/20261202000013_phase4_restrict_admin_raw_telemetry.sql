-- Phase 4: system administrators no longer read raw telemetry of every household.
--
-- Since Phase 0 the readings_read policy let any system administrator read all raw sensor readings,
-- including live readings of paired household devices (engineering console). Platform authority
-- must not grant unrestricted household surveillance, nor research data without consent. Raw
-- readings are now visible to a system administrator only when they belong to:
--   * no household (unpaired lab and provisioning devices), or
--   * a household that CURRENTLY has research consent, is not archived and is not a demonstration
--     household (consent withdrawal takes effect immediately).
-- Household members' access is unchanged. Device-level operational counts (no values) remain
-- available through platform_device_quality(). Forward-only; no data changes.

create or replace function public.research_visible_households() returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(id), '{}') from public.households
   where research_consent and archived_at is null and not is_demonstration
$$;
revoke execute on function public.research_visible_households() from public, anon;
grant execute on function public.research_visible_households() to authenticated;

drop policy if exists readings_read on public.sensor_readings;
create policy readings_read on public.sensor_readings for select to authenticated
  using (household_id = (select public.current_household_id())
         or ((select public.is_system_admin())
             and (household_id is null or household_id = any ((select public.research_visible_households())::uuid[]))));

-- Last-24-hour data-quality counts for one device (no sensor values, no household identity).
create or replace function public.platform_device_quality(p_device uuid)
returns table (readings int, invalid_gas int, invalid_env int, sequence_gaps int, clock_flags int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  select count(*)::int, count(*) filter (where not (mq6_valid and mq2_valid))::int, count(*) filter (where not dht22_valid)::int,
         count(*) filter (where exists (select 1 from unnest(quality_flags) f where f like 'gap_%'))::int,
         count(*) filter (where 'clock_suspect' = any(quality_flags) or 'time_from_uptime' = any(quality_flags))::int
    from public.sensor_readings where device_id = p_device and sampled_at > now() - interval '24 hours';
end $$;
revoke execute on function public.platform_device_quality(uuid) from public, anon;
grant execute on function public.platform_device_quality(uuid) to authenticated;
