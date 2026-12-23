-- Phase 4.5: platform intelligence in DATABASE tenancy mode. Forward-only, non-destructive.
--
-- In database mode household data (readings, hourly summaries, alerts, acknowledgements, notification
-- logs) lives in each household's own database, which the control plane cannot query. The platform
-- functions therefore read the versioned, replace-by-key PROJECTIONS (platform_tenant_*) that the
-- maintenance worker synchronises from each household database (aggregates and coverage counters only).
--
-- Each function below is the Phase 4 function (migration 0012/0013) with its household-data sources made
-- MODE-EXCLUSIVE: `where not public.tenancy_is_database()` on the shared tables and
-- `where public.tenancy_is_database()` on the projections. Exactly one side contributes rows in either
-- mode, so a household is never counted twice (e.g. legacy shared rows left after a migration are ignored
-- in database mode). In shared mode the results are those of Phase 4.
--
-- Freshness is explicit: platform_tenant_freshness() reports per household whether its projection is
-- fresh, stale or missing, so a page can show "data synchronised at ..." instead of silent zeros.

create or replace function public.tenancy_is_database() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select mode = 'database' from public.tenancy_settings limit 1), false)
$$;
revoke execute on function public.tenancy_is_database() from public, anon;
grant execute on function public.tenancy_is_database() to authenticated, jk_service, jk_maintenance;

-- ================================================================ overview
create or replace function public.platform_overview()
returns table (
  households_total int, households_active int, households_archived int, households_without_members int, households_demonstration int,
  physical_total int, virtual_total int, revoked_total int, physical_paired int, physical_unpaired int,
  physical_connected int, physical_disconnected int, physical_never_reported int, physical_monitoring_now int, physical_sensor_fault int,
  physical_in_demonstration int, incidents_active_real int, incidents_active_test_mode int, incidents_active_practice int, incidents_active_demonstration int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  with h as (
    select x.id, x.archived_at, x.is_demonstration, exists (select 1 from public.household_members m where m.household_id = x.id) has_members
      from public.households x
  ), d as (
    select v.*, coalesce(hh.is_demonstration, false) demo,
           (v.kind = 'physical' and v.state = 'active' and v.household_id is not null) paired,
           v.last_seen_at > now() - make_interval(secs => public.evidence_window_s(s.sample_interval_ms)) fresh,
           s.mq6_valid, s.mq2_valid
      from public.devices v left join public.device_status s on s.device_id = v.id left join public.households hh on hh.id = v.household_id
  ), a as (
    select public.alert_provenance(e.is_simulation, e.details) prov, coalesce(hh.is_demonstration, false) demo
      from public.alert_events e left join public.households hh on hh.id = e.household_id where e.status = 'active'
       and not public.tenancy_is_database()
    union all
    select ai ->> 'provenance', coalesce(hh.is_demonstration, false)
      from public.platform_tenant_snapshots ps join public.households hh on hh.id = ps.household_id
      cross join lateral jsonb_array_elements(coalesce(ps.summary -> 'activeIncidents', '[]'::jsonb)) ai
      cross join lateral generate_series(1, greatest((ai ->> 'n')::int, 0))
     where public.tenancy_is_database()
  )
  select (select count(*)::int from h where not is_demonstration),
         (select count(*)::int from h where not is_demonstration and archived_at is null and has_members),
         (select count(*)::int from h where not is_demonstration and archived_at is not null),
         (select count(*)::int from h where not is_demonstration and archived_at is null and not has_members),
         (select count(*)::int from h where is_demonstration),
         (select count(*)::int from d where kind = 'physical' and state <> 'revoked' and not demo),
         (select count(*)::int from d where kind = 'virtual' and state <> 'revoked'),
         (select count(*)::int from d where state = 'revoked'),
         (select count(*)::int from d where paired and not demo),
         (select count(*)::int from d where kind = 'physical' and state = 'unpaired'),
         (select count(*)::int from d where paired and not demo and fresh),
         (select count(*)::int from d where paired and not demo and last_seen_at is not null and not coalesce(fresh, false)),
         (select count(*)::int from d where kind = 'physical' and state <> 'revoked' and not demo and last_seen_at is null),
         (select count(*)::int from d where paired and not demo and fresh and mq6_valid and mq2_valid),
         (select count(*)::int from d where paired and not demo and (mq6_valid = false or mq2_valid = false)),
         (select count(*)::int from d where kind = 'physical' and state <> 'revoked' and demo),
         (select count(*)::int from a where prov = 'real' and not demo),
         (select count(*)::int from a where prov = 'test_mode' and not demo),
         (select count(*)::int from a where prov = 'practice' and not demo),
         (select count(*)::int from a where demo);
end $$;

-- ================================================================ household detail
create or replace function public.platform_household_detail(p_ref text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare hid uuid; n int; out jsonb;
begin
  perform public.assert_system_admin();
  if p_ref is null or p_ref !~ '^H-[0-9a-f]{8}$' then perform public.raise_app('VALIDATION_FAILED'); end if;
  select count(*) into n from public.households x where public.household_ref(x.id) = p_ref;
  if n <> 1 then return null; end if;
  select x.id into hid from public.households x where public.household_ref(x.id) = p_ref;
  select jsonb_build_object(
    'ref', p_ref,
    'createdOn', (x.created_at at time zone 'Asia/Kolkata')::date,
    'archivedOn', (x.archived_at at time zone 'Asia/Kolkata')::date,
    'isDemonstration', x.is_demonstration,
    'researchConsent', x.research_consent,
    'members', (select count(*) from public.household_members m where m.household_id = hid),
    'adminAssigned', exists (select 1 from public.household_members m where m.household_id = hid and m.role = 'admin'),
    'seatsUsed', (select count(*) from public.household_members m where m.household_id = hid and m.occupies_seat),
    'pendingInvitations', (select count(*) from public.household_invitations i where i.household_id = hid and i.status = 'pending' and i.expires_at > now()),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'serial', left(v.serial, 4) || '…' || right(v.serial, 3), 'kind', v.kind, 'state', v.state,
        'firmware', v.firmware_version, 'pairedOn', (v.paired_at at time zone 'Asia/Kolkata')::date, 'lastContact', v.last_seen_at,
        'connected', v.last_seen_at > now() - make_interval(secs => public.evidence_window_s(s.sample_interval_ms)),
        'sensorsValid', jsonb_build_object('mq6', s.mq6_valid, 'mq2', s.mq2_valid, 'dht', s.dht22_valid)) order by v.kind, v.created_at)
        from public.devices v left join public.device_status s on s.device_id = v.id where v.household_id = hid and v.state <> 'revoked'), '[]'::jsonb),
    'incidents30d', case when not public.tenancy_is_database() then (select jsonb_build_object('real', count(*) filter (where public.alert_provenance(e.is_simulation, e.details) = 'real'),
        'testMode', count(*) filter (where public.alert_provenance(e.is_simulation, e.details) = 'test_mode'),
        'practice', count(*) filter (where e.is_simulation), 'activeNow', count(*) filter (where e.status = 'active'))
        from public.alert_events e where e.household_id = hid and e.started_at > now() - interval '30 days')
      else (select jsonb_build_object('real', coalesce(sum(i.incidents) filter (where i.provenance = 'real'), 0),
        'testMode', coalesce(sum(i.incidents) filter (where i.provenance = 'test_mode'), 0),
        'practice', coalesce(sum(i.incidents) filter (where i.provenance = 'practice'), 0),
        'activeNow', (select coalesce(sum((ai ->> 'n')::int), 0) from public.platform_tenant_snapshots ps
                        cross join lateral jsonb_array_elements(coalesce(ps.summary -> 'activeIncidents', '[]'::jsonb)) ai where ps.household_id = hid))
        from public.platform_tenant_incidents i
       where i.household_id = hid and i.day_ist > (now() at time zone 'Asia/Kolkata')::date - 30) end,
    -- database mode: when this household's figures were last synchronised (null in shared mode)
    'sync', case when public.tenancy_is_database() then (select jsonb_build_object('state', f.sync_state, 'syncedAt', f.synced_at, 'registry', f.registry_status)
        from public.platform_tenant_freshness() f where f.household_ref = p_ref) end)
    into out from public.households x where x.id = hid;
  return out;
end $$;

-- ================================================================ connectivity evidence
create or replace function public.platform_device_hours(p_from timestamptz, p_to timestamptz)
returns table (device_id uuid, household_ref text, is_demonstration boolean, paired_at timestamptz, hour_start timestamptz, readings int,
  valid_gas int, first_t double precision, last_t double precision, last_ok boolean, connected_s double precision, monitored_s double precision,
  gaps jsonb, evidence_window_s int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  return query
  select h.device_id, public.household_ref(h.household_id), x.is_demonstration, v.paired_at, h.hour_start, h.readings, h.valid_gas,
         date_part('epoch', h.first_at), date_part('epoch', h.last_at), h.last_ok, h.connected_s, h.monitored_s, h.gaps, h.evidence_window_s
    from public.sensor_hourly h join public.households x on x.id = h.household_id join public.devices v on v.id = h.device_id
   where h.hour_start >= p_from - interval '1 hour' and h.hour_start < p_to and v.household_id = h.household_id
     and not public.tenancy_is_database()
  union all
  select h.device_id, public.household_ref(h.household_id), x.is_demonstration, v.paired_at, h.hour_start, h.readings, h.valid_gas,
         h.first_t, h.last_t, h.last_ok, h.connected_s, h.monitored_s, h.gaps, h.evidence_window_s
    from public.platform_tenant_hours h join public.households x on x.id = h.household_id join public.devices v on v.id = h.device_id
   where h.hour_start >= p_from - interval '1 hour' and h.hour_start < p_to and v.household_id = h.household_id
     and public.tenancy_is_database()
   order by 1, 5
   limit 400000;
end $$;

-- ================================================================ incidents
create or replace function public.platform_incident_counts(p_from timestamptz, p_to timestamptz)
returns table (day_ist date, provenance text, severity text, type text, demonstration boolean, active int, incidents int, households int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  return query
  select (e.started_at at time zone 'Asia/Kolkata')::date, public.alert_provenance(e.is_simulation, e.details), e.severity::text, e.type::text,
         coalesce(x.is_demonstration, false), count(*) filter (where e.status = 'active')::int, count(*)::int, count(distinct e.household_id)::int
    from public.alert_events e left join public.households x on x.id = e.household_id
   where e.started_at >= p_from and e.started_at < p_to and not public.tenancy_is_database()
   group by 1, 2, 3, 4, 5
  union all
  -- projection granularity is the IST day: days overlapping the period are included whole
  select i.day_ist, i.provenance, i.severity, i.type, coalesce(x.is_demonstration, false), sum(i.active)::int, sum(i.incidents)::int,
         count(distinct i.household_id)::int
    from public.platform_tenant_incidents i left join public.households x on x.id = i.household_id
   where i.day_ist >= (p_from at time zone 'Asia/Kolkata')::date and i.day_ist <= ((p_to - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
     and public.tenancy_is_database()
   group by 1, 2, 3, 4, 5;
end $$;

-- ================================================================ acknowledgement timing
create or replace function public.platform_ack_summary(p_from timestamptz, p_to timestamptz)
returns table (incidents int, acknowledged int, households int, suppressed boolean, median_s double precision, p90_s double precision)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare n int; k int; hh int; med double precision; p90 double precision;
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  with a as (
    select e.household_id, (select min(k.acknowledged_at) from public.alert_acknowledgements k where k.alert_id = e.id) - e.started_at d
      from public.alert_events e join public.households x on x.id = e.household_id
     where e.started_at >= p_from and e.started_at < p_to and not x.is_demonstration
       and public.alert_provenance(e.is_simulation, e.details) = 'real' and not public.tenancy_is_database()
    union all
    -- projection: one row per acknowledged real incident (its delay) plus one null per unacknowledged one
    select ad.household_id, make_interval(secs => u.delay::double precision)
      from public.platform_tenant_ack_delays ad join public.households x on x.id = ad.household_id
      cross join lateral unnest(ad.delays_s) u(delay)
     where ad.day_ist >= (p_from at time zone 'Asia/Kolkata')::date and ad.day_ist <= ((p_to - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
       and not x.is_demonstration and public.tenancy_is_database()
    union all
    select ad.household_id, null::interval
      from public.platform_tenant_ack_delays ad join public.households x on x.id = ad.household_id
      cross join lateral generate_series(1, greatest(ad.incidents - coalesce(cardinality(ad.delays_s), 0), 0))
     where ad.day_ist >= (p_from at time zone 'Asia/Kolkata')::date and ad.day_ist <= ((p_to - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
       and not x.is_demonstration and public.tenancy_is_database())
  select count(*)::int, count(d)::int, count(distinct household_id)::int,
         percentile_cont(0.5) within group (order by greatest(0, date_part('epoch', d))) filter (where d is not null),
         percentile_cont(0.9) within group (order by greatest(0, date_part('epoch', d))) filter (where d is not null)
    into n, k, hh, med, p90 from a;
  incidents := n; acknowledged := k; households := hh; suppressed := (n < 5 or hh < 3);
  median_s := case when suppressed then null else med end; p90_s := case when suppressed then null else p90 end;
  return next;
end $$;

-- ================================================================ notifications
create or replace function public.platform_notification_stats(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  select jsonb_build_object(
    'outcomes', coalesce((select jsonb_agg(r) from (
        select l.channel, l.status,
               case when l.status = 'failed' then 'provider_error'
                    when l.detail ilike '%not configured%' then 'not_configured'
                    when l.detail ilike '%no subscription%' then 'no_subscription'
                    when l.detail ilike '%disabled%' then 'disabled'
                    when l.detail ilike '%simulat%' then 'practice' when l.status = 'skipped' then 'other' else null end reason,
               public.alert_provenance(a.is_simulation, a.details) provenance, coalesce(x.is_demonstration, false) demonstration, count(*)::int n
          from public.notification_logs l left join public.alert_events a on a.id = l.alert_id left join public.households x on x.id = l.household_id
         where l.created_at >= p_from and l.created_at < p_to and not public.tenancy_is_database()
         group by 1, 2, 3, 4, 5
        union all
        select n.channel, n.status, nullif(n.reason, ''), nullif(n.provenance, ''), coalesce(x.is_demonstration, false), sum(n.n)::int
          from public.platform_tenant_notifications n left join public.households x on x.id = n.household_id
         where n.day_ist >= (p_from at time zone 'Asia/Kolkata')::date and n.day_ist <= ((p_to - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
           and public.tenancy_is_database()
         group by 1, 2, 3, 4, 5) r), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(r order by r.day_ist) from (
        select (l.created_at at time zone 'Asia/Kolkata')::date as day_ist, count(*) filter (where l.status = 'sent')::int accepted,
               count(*) filter (where l.status = 'failed')::int failed, count(*) filter (where l.status = 'skipped')::int skipped
          from public.notification_logs l where l.channel = 'push' and l.created_at >= p_from and l.created_at < p_to and not public.tenancy_is_database() group by 1
        union all
        select n.day_ist, coalesce(sum(n.n) filter (where n.status = 'sent'), 0)::int, coalesce(sum(n.n) filter (where n.status = 'failed'), 0)::int,
               coalesce(sum(n.n) filter (where n.status = 'skipped'), 0)::int
          from public.platform_tenant_notifications n
         where n.channel = 'push' and n.day_ist >= (p_from at time zone 'Asia/Kolkata')::date
           and n.day_ist <= ((p_to - interval '1 microsecond') at time zone 'Asia/Kolkata')::date and public.tenancy_is_database()
         group by 1) r), '[]'::jsonb),
    'subscriptions', (select jsonb_build_object(
        'active', count(*) filter (where s.revoked_at is null),
        'activeWithRecentFailures', count(*) filter (where s.revoked_at is null and s.failure_count > 0),
        'accountsWithActive', count(distinct s.user_id) filter (where s.revoked_at is null),
        'revokedAfterFailures', count(*) filter (where s.revoked_at is not null and s.failure_count > 0),
        'revokedOther', count(*) filter (where s.revoked_at is not null and s.failure_count = 0),
        'lastProviderAcceptance', max(s.last_success_at)) from public.notification_subscriptions s))
    into out;
  return out;
end $$;

-- ================================================================ research summary
create or replace function public.platform_research_summary(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  select jsonb_build_object(
    'households', (select jsonb_build_object(
        'consenting', count(*) filter (where research_consent and archived_at is null and not is_demonstration),
        'notConsenting', count(*) filter (where not research_consent and archived_at is null and not is_demonstration),
        'archived', count(*) filter (where archived_at is not null and not is_demonstration),
        'demonstration', count(*) filter (where is_demonstration)) from public.households),
    'eligible', case when public.tenancy_is_database() then (select jsonb_build_object('devices', count(distinct h.device_id), 'hours', count(*),
        'readings', coalesce(sum(h.readings), 0), 'validGas', coalesce(sum(h.valid_gas), 0), 'deviceTest', coalesce(sum(h.device_test), 0),
        -- per-sensor validity counters stay in the household databases (not projected)
        'validEnv', null, 'mq6Valid', null, 'mq2Valid', null, 'humidityValid', null, 'first', min(h.hour_start), 'last', max(h.hour_start))
        from public.platform_tenant_hours h join public.households x on x.id = h.household_id
       where x.research_consent and x.archived_at is null and not x.is_demonstration and h.hour_start >= p_from and h.hour_start < p_to)
      else (select jsonb_build_object('devices', count(distinct h.device_id), 'hours', count(*), 'readings', coalesce(sum(h.readings), 0),
        'validGas', coalesce(sum(h.valid_gas), 0), 'deviceTest', coalesce(sum(h.device_test), 0), 'validEnv', coalesce(sum(h.t_n), 0),
        'mq6Valid', coalesce(sum(h.mq6_n), 0), 'mq2Valid', coalesce(sum(h.mq2_n), 0), 'humidityValid', coalesce(sum(h.h_n), 0),
        'first', min(h.hour_start), 'last', max(h.hour_start))
        from public.sensor_hourly h join public.households x on x.id = h.household_id
       where x.research_consent and x.archived_at is null and not x.is_demonstration and h.hour_start >= p_from and h.hour_start < p_to) end,
    'notEligible', case when public.tenancy_is_database() then (select jsonb_build_object('readings', coalesce(sum(h.readings), 0), 'demonstrationReadings', coalesce(sum(h.readings) filter (where x.is_demonstration), 0))
        from public.platform_tenant_hours h join public.households x on x.id = h.household_id
       where not (x.research_consent and x.archived_at is null and not x.is_demonstration) and h.hour_start >= p_from and h.hour_start < p_to)
      else (select jsonb_build_object('readings', coalesce(sum(h.readings), 0), 'demonstrationReadings', coalesce(sum(h.readings) filter (where x.is_demonstration), 0))
        from public.sensor_hourly h join public.households x on x.id = h.household_id
       where not (x.research_consent and x.archived_at is null and not x.is_demonstration) and h.hour_start >= p_from and h.hour_start < p_to) end,
    'pendingHours', case when public.tenancy_is_database()
      then (select coalesce(sum((ps.summary -> 'rollup' ->> 'dirtyHours')::int), 0) from public.platform_tenant_snapshots ps)
      else (select count(*) from public.sensor_hourly_dirty d where d.hour_start >= p_from and d.hour_start < p_to) end,
    'lab', (select jsonb_build_object('readings', count(*), 'sessions', count(distinct r.session_id))
        from public.sensor_readings r where r.household_id is null and r.sampled_at >= p_from and r.sampled_at < p_to),
    -- database mode: practice readings stay in each household database (not projected): null, not zero
    'practiceReadings', case when public.tenancy_is_database() then null
      else (select count(*) from public.simulation_readings r where r.sampled_at >= p_from and r.sampled_at < p_to) end,
    'mode', (select mode from public.tenancy_settings limit 1),
    'exports', coalesce((select jsonb_agg(e order by e.created_at desc) from (
        select re.id, re.created_at, re.dataset, re.purpose, re.row_count, re.range_from, re.range_to, re.anonymized
          from public.research_exports re order by re.created_at desc limit 20) e), '[]'::jsonb))
    into out;
  return out;
end $$;

-- ================================================================ research dataset (shared mode only)
create or replace function public.platform_research_dataset(p_from timestamptz, p_to timestamptz, p_purpose text)
returns table (device_key text, hour_start timestamptz, readings int, valid_gas int,
  mq6_min int, mq6_max int, mq6_avg numeric, mq2_min int, mq2_max int, mq2_avg numeric,
  t_min numeric, t_max numeric, t_avg numeric, h_min numeric, h_max numeric, h_avg numeric, connected_s numeric, monitored_s numeric)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare salt text := encode(gen_random_bytes_compat(), 'hex'); n int; excluded int;
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  if public.tenancy_is_database() then perform public.raise_app('USE_TENANT_RESEARCH_EXTRACTION'); end if;
  if p_purpose is null or char_length(trim(p_purpose)) not between 10 and 300 then perform public.raise_app('VALIDATION_FAILED'); end if;
  select count(*)::int into excluded from public.sensor_hourly h join public.households x on x.id = h.household_id
   where x.research_consent and x.archived_at is null and not x.is_demonstration and h.hour_start >= p_from and h.hour_start < p_to and h.device_test > 0;
  return query
  select left(encode(sha256(convert_to(salt || h.device_id::text, 'UTF8')), 'hex'), 12), h.hour_start, h.readings, h.valid_gas,
         h.mq6_min, h.mq6_max, round(h.mq6_sum::numeric / nullif(h.mq6_n, 0), 1), h.mq2_min, h.mq2_max, round(h.mq2_sum::numeric / nullif(h.mq2_n, 0), 1),
         h.t_min, h.t_max, round(h.t_sum / nullif(h.t_n, 0), 2), h.h_min, h.h_max, round(h.h_sum / nullif(h.h_n, 0), 2),
         round(h.connected_s::numeric, 1), round(h.monitored_s::numeric, 1)
    from public.sensor_hourly h join public.households x on x.id = h.household_id
   where x.research_consent and x.archived_at is null and not x.is_demonstration and h.hour_start >= p_from and h.hour_start < p_to and h.device_test = 0
   order by 1, 2
   limit 50000;
  get diagnostics n = row_count;
  insert into public.research_exports (requested_by, row_count, anonymized, purpose, dataset, range_from, range_to, details)
  values (auth.uid(), n, true, trim(p_purpose), 'hourly_consented_physical', p_from, p_to,
          jsonb_build_object('excluded_device_test_hours', excluded, 'consent_checked_at', now(), 'pseudonymised', true, 'precision', 'hour'));
  perform public.audit('platform.research_export', null, 'research_export', null, jsonb_build_object('result', n, 'days', ceil(date_part('epoch', p_to - p_from) / 86400)));
end $$;

-- ================================================================ device quality
create or replace function public.platform_device_quality(p_device uuid)
returns table (readings int, invalid_gas int, invalid_env int, sequence_gaps int, clock_flags int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  select count(*)::int, count(*) filter (where not (mq6_valid and mq2_valid))::int, count(*) filter (where not dht22_valid)::int,
         count(*) filter (where exists (select 1 from unnest(quality_flags) f where f like 'gap_%'))::int,
         count(*) filter (where 'clock_suspect' = any(quality_flags) or 'time_from_uptime' = any(quality_flags))::int
    from public.sensor_readings where device_id = p_device and sampled_at > now() - interval '24 hours' and not public.tenancy_is_database()
  union all
  -- database mode: the counts the household database reported in its last snapshot (no values)
  select (q ->> 'readings')::int, (q ->> 'invalidGas')::int, (q ->> 'invalidEnv')::int, (q ->> 'sequenceGaps')::int, (q ->> 'clockFlags')::int
    from public.platform_tenant_snapshots ps
    cross join lateral jsonb_array_elements(coalesce(ps.summary -> 'devices', '[]'::jsonb)) dv
    cross join lateral (select dv -> 'quality24h' as q) z
   where public.tenancy_is_database() and dv ->> 'id' = p_device::text and q is not null;
end $$;

-- ================================================================ tenancy infrastructure (database mode)
-- Per household: registry status, schema version, projection freshness. A household reference only; no
-- database name, login, credential or connection detail. stale = synchronised longer ago than p_stale.
create or replace function public.platform_tenant_freshness(p_stale interval default interval '2 hours')
returns table (household_ref text, is_demonstration boolean, archived boolean, registry_status text, schema_version int, ready_at timestamptz,
  synced_at timestamptz, snapshot_generated_at timestamptz, sync_state text, maintenance_failures int, last_error_code text, database_bytes bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  select public.household_ref(x.id), x.is_demonstration, x.archived_at is not null, t.status, t.schema_version, t.ready_at,
         ps.synced_at, ps.generated_at,
         case when t.household_id is null then 'not_applicable'
              when ps.household_id is null then 'missing'
              when ps.synced_at < now() - p_stale then 'stale' else 'fresh' end,
         coalesce(m.consecutive_failures, 0), coalesce(m.last_error_code, t.last_error_code),
         (ps.summary -> 'storage' ->> 'databaseBytes')::bigint
    from public.households x
    left join public.tenant_databases t on t.household_id = x.id
    left join public.platform_tenant_snapshots ps on ps.household_id = x.id
    left join public.tenant_maintenance m on m.household_id = x.id
   order by x.created_at
   limit 2000;
end $$;

-- Totals for the infrastructure section: registry states, job queue, projection freshness, storage.
create or replace function public.platform_tenancy_overview(p_stale interval default interval '2 hours') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.assert_system_admin();
  select jsonb_build_object(
    'mode', (select mode from public.tenancy_settings limit 1),
    'expectedSchemaVersion', (select tenant_schema_version from public.tenancy_settings limit 1),
    'registry', coalesce((select jsonb_object_agg(status, n) from (select status, count(*)::int n from public.tenant_databases group by 1) r), '{}'::jsonb),
    'jobs', coalesce((select jsonb_object_agg(k, n) from (select kind || ':' || status k, count(*)::int n from public.tenant_jobs
        where status in ('pending', 'running', 'retry_scheduled', 'failed') group by 1) r), '{}'::jsonb),
    'oldestPendingJob', (select min(created_at) from public.tenant_jobs where status in ('pending', 'retry_scheduled')),
    'sync', (select jsonb_build_object('fresh', count(*) filter (where f.sync_state = 'fresh'), 'stale', count(*) filter (where f.sync_state = 'stale'),
        'missing', count(*) filter (where f.sync_state = 'missing'), 'lastSyncedAt', max(f.synced_at),
        'oldestSyncedAt', min(f.synced_at) filter (where f.sync_state <> 'missing'))
        from public.platform_tenant_freshness(p_stale) f where f.sync_state <> 'not_applicable'),
    'storage', (select jsonb_build_object('householdDatabases', count(*), 'totalBytes', coalesce(sum((summary -> 'storage' ->> 'databaseBytes')::bigint), 0),
        'largestBytes', max((summary -> 'storage' ->> 'databaseBytes')::bigint)) from public.platform_tenant_snapshots),
    'credentialKeys', coalesce((select jsonb_object_agg(key_id, n) from (select key_id, count(*)::int n from public.tenant_credentials
        where retired_at is null group by 1) r), '{}'::jsonb))
    into out;
  return out;
end $$;

-- Hourly-summary progress across household databases, from their last snapshots and the worker's
-- per-household maintenance state (database mode counterpart of the Phase 4 rollup status).
create or replace function public.platform_tenant_rollup_status() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.assert_system_admin();
  select jsonb_build_object(
    'households', count(*),
    'dirtyTotal', coalesce(sum((ps.summary -> 'rollup' ->> 'dirtyHours')::int), 0),
    'oldestDirtyAt', min((ps.summary -> 'rollup' ->> 'oldestDirty')::timestamptz),
    'backfillComplete', coalesce(bool_and(coalesce((ps.summary -> 'rollup' ->> 'backfillDone')::boolean, false)), true),
    'rawPurgedBefore', min((ps.summary -> 'rollup' ->> 'rawPurgedBefore')::timestamptz),
    'lastSuccessAt', (select max(m.last_rollup_at) from public.tenant_maintenance m where m.last_rollup_status in ('ok', 'partial')),
    'householdsFailing', (select count(*) from public.tenant_maintenance m where m.consecutive_failures > 0),
    'lastPassAt', (select max(m.updated_at) from public.tenant_maintenance m))
    into out from public.platform_tenant_snapshots ps;
  return out;
end $$;

-- ================================================================ research extraction (database mode)
-- Households whose data may be extracted NOW (consent given, not archived, not a demonstration, household
-- database ready). Returned to the SERVER only (it never reaches a browser); the server re-checks with
-- platform_research_still_consenting() after extraction and drops any household that withdrew meanwhile.
create or replace function public.platform_research_consenting() returns setof uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query select x.id from public.households x join public.tenant_databases t on t.household_id = x.id and t.status = 'ready'
    where x.research_consent and x.archived_at is null and not x.is_demonstration order by x.id;
end $$;

create or replace function public.platform_research_still_consenting(p_ids uuid[]) returns setof uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query select x.id from public.households x where x.id = any(p_ids) and x.research_consent and x.archived_at is null and not x.is_demonstration;
end $$;

-- Records a database-mode research export (purpose, size, exclusions) and audits it; the same record the
-- shared-mode function writes.
create or replace function public.platform_record_research_export(p_from timestamptz, p_to timestamptz, p_purpose text, p_rows int,
  p_excluded int, p_households int, p_withdrawn int, p_unavailable int default 0) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
  if p_purpose is null or char_length(trim(p_purpose)) not between 10 and 300 then perform public.raise_app('VALIDATION_FAILED'); end if;
  insert into public.research_exports (requested_by, row_count, anonymized, purpose, dataset, range_from, range_to, details)
  values (auth.uid(), p_rows, true, trim(p_purpose), 'hourly_consented_physical', p_from, p_to,
          jsonb_build_object('excluded_device_test_hours', p_excluded, 'consent_checked_at', now(), 'pseudonymised', true, 'precision', 'hour',
                             'households', p_households, 'withdrawn_during_extraction', p_withdrawn,
                             -- household databases that could not be read: the export is incomplete, and says so
                             'households_unavailable', p_unavailable, 'complete', p_unavailable = 0, 'source', 'household_databases'));
  perform public.audit('platform.research_export', null, 'research_export', null, jsonb_build_object('result', p_rows, 'days', ceil(date_part('epoch', p_to - p_from) / 86400)));
end $$;

-- ================================================================ grants
revoke execute on function public.platform_tenant_freshness(interval), public.platform_tenancy_overview(interval), public.platform_tenant_rollup_status(),
  public.platform_research_consenting(), public.platform_research_still_consenting(uuid[]),
  public.platform_record_research_export(timestamptz, timestamptz, text, int, int, int, int, int) from public, anon;
grant execute on function public.platform_tenant_freshness(interval), public.platform_tenancy_overview(interval), public.platform_tenant_rollup_status(),
  public.platform_research_consenting(), public.platform_research_still_consenting(uuid[]),
  public.platform_record_research_export(timestamptz, timestamptz, text, int, int, int, int, int) to authenticated;
