-- Phase 4: platform intelligence for system administrators. Forward-only, non-destructive.
--
-- System administrators have NO row access to households, members, profiles, invitations or
-- hourly sensor summaries (RLS). Platform pages use the functions below instead. Each one:
--   * is SECURITY DEFINER with search_path = public, pg_temp, and starts with assert_system_admin();
--   * returns aggregates or a one-way household reference (H-xxxxxxxx), never names, emails,
--     member identities, password hashes, sessions, subscription endpoints/keys or device secrets;
--   * is bounded (period <= 31 days, LIMIT <= 100 or a fixed small result).
-- Metric definitions: docs/architecture/SYSTEM_ADMIN_ARCHITECTURE.md.

-- ================================================================ helpers
create or replace function public.household_ref(p_id uuid) returns text
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select case when p_id is null then null else 'H-' || left(encode(sha256(convert_to(p_id::text, 'UTF8')), 'hex'), 8) end
$$;

create or replace function public.assert_system_admin() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_system_admin() then perform public.raise_app('FORBIDDEN'); end if;
end $$;

create or replace function public.assert_period(p_from timestamptz, p_to timestamptz) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '31 days 1 hour' then perform public.raise_app('RANGE_INVALID'); end if;
end $$;

-- Provenance of an incident row: practice (virtual device), test_mode (real device running a
-- software-simulated leak) or real. Same rule as analytics.ts alertProvenance().
create or replace function public.alert_provenance(p_is_simulation boolean, p_details jsonb) returns text
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select case when p_is_simulation then 'practice'
              when coalesce((p_details ->> 'software_simulation')::boolean, false) then 'test_mode' else 'real' end
$$;

-- ================================================================ overview
-- Definitions (also in SYSTEM_ADMIN_ARCHITECTURE.md):
--  active household   = not archived AND at least one member (NOT based on sign-in activity)
--  paired physical    = physical, state active, assigned to a household
--  connected          = paired physical whose last contact is within its evidence window G
--                       (max(90 s, 3 x upload interval): the same staleness rule as Home)
--  disconnected       = paired physical that has reported before but not within G
--  never reported     = physical, not revoked, no contact ever
--  monitoring now     = connected AND both gas sensors valid in the last report
-- Demonstration households are counted separately and excluded from the non-demonstration figures.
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

-- ================================================================ households (no names)
create or replace function public.platform_households(p_search text default null, p_status text default 'all', p_device text default 'all',
  p_sort text default 'created_desc', p_limit int default 25, p_offset int default 0)
returns table (household_ref text, created_on date, status text, is_demonstration boolean, members int, admin_assigned boolean,
  admin_uses_seat boolean, seats_used int, pending_invitations int, physical_device text, has_practice_device boolean,
  last_device_contact timestamptz, research_consent boolean, issues text[], total bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare q text := upper(regexp_replace(coalesce(p_search, ''), '[^0-9A-Fa-f-]', '', 'g'));
begin
  perform public.assert_system_admin();
  if p_limit not between 1 and 100 or p_offset not between 0 and 100000
     or p_status not in ('all', 'active', 'archived', 'demonstration')
     or p_device not in ('all', 'with_device', 'no_device', 'disconnected', 'never_reported', 'issues')
     or p_sort not in ('created_desc', 'created_asc', 'contact_desc', 'members_desc') then
    perform public.raise_app('VALIDATION_FAILED');
  end if;
  return query
  with base as (
    select x.id, x.created_at, x.archived_at, x.is_demonstration demo, x.research_consent,
           (select count(*)::int from public.household_members m where m.household_id = x.id) n_members,
           exists (select 1 from public.household_members m where m.household_id = x.id and m.role = 'admin') has_admin,
           coalesce((select m.occupies_seat from public.household_members m where m.household_id = x.id and m.role = 'admin'), false) admin_seat,
           (select count(*)::int from public.household_members m where m.household_id = x.id and m.occupies_seat) n_seats,
           (select count(*)::int from public.household_invitations i where i.household_id = x.id and i.status = 'pending' and i.expires_at > now()) n_pending,
           (select v.last_seen_at from public.devices v where v.household_id = x.id and v.kind = 'physical' and v.state = 'active' limit 1) phys_seen,
           exists (select 1 from public.devices v where v.household_id = x.id and v.kind = 'physical' and v.state = 'active') has_phys,
           (select v.last_seen_at > now() - make_interval(secs => public.evidence_window_s(s.sample_interval_ms))
              from public.devices v left join public.device_status s on s.device_id = v.id
             where v.household_id = x.id and v.kind = 'physical' and v.state = 'active' limit 1) phys_fresh,
           (select (s.mq6_valid = false or s.mq2_valid = false) from public.devices v join public.device_status s on s.device_id = v.id
             where v.household_id = x.id and v.kind = 'physical' and v.state = 'active' limit 1) phys_fault,
           exists (select 1 from public.devices v where v.household_id = x.id and v.kind = 'virtual' and v.state = 'active') has_virt
      from public.households x
  ), c as (
    select b.*, public.household_ref(b.id) ref,
           case when b.archived_at is not null then 'archived' else 'active' end st,
           case when not b.has_phys then 'none' when b.phys_seen is null then 'never_reported' when b.phys_fresh then 'connected' else 'disconnected' end dev,
           array_remove(array[
             case when b.archived_at is null and not b.has_phys then 'no_device' end,
             case when b.has_phys and b.phys_seen is null then 'device_never_reported' end,
             case when b.has_phys and b.phys_seen is not null and not coalesce(b.phys_fresh, false) then 'device_disconnected' end,
             case when coalesce(b.phys_fault, false) then 'sensor_fault' end,
             case when b.archived_at is null and not b.has_admin then 'no_admin' end], null) iss
      from base b
  ), f as (
    select * from c
     where (q = '' or lower(replace(c.ref, '-', '')) like '%' || lower(replace(q, '-', '')) || '%')
       and (p_status = 'all' or (p_status = 'demonstration' and c.demo) or (p_status <> 'demonstration' and c.st = p_status))
       and (p_device = 'all' or (p_device = 'with_device' and c.has_phys) or (p_device = 'no_device' and not c.has_phys)
            or (p_device = 'disconnected' and c.dev = 'disconnected') or (p_device = 'never_reported' and c.dev = 'never_reported')
            or (p_device = 'issues' and cardinality(c.iss) > 0))
  )
  select f.ref, (f.created_at at time zone 'Asia/Kolkata')::date, f.st, f.demo, f.n_members, f.has_admin, f.admin_seat, f.n_seats, f.n_pending,
         f.dev, f.has_virt, f.phys_seen, f.research_consent, f.iss, count(*) over ()
    from f
   order by case when p_sort = 'created_asc' then f.created_at end asc,
            case when p_sort = 'created_desc' then f.created_at end desc,
            case when p_sort = 'contact_desc' then f.phys_seen end desc nulls last,
            case when p_sort = 'members_desc' then f.n_members end desc,
            f.ref
   limit p_limit offset p_offset;
end $$;

-- One household by reference: lifecycle, seats, devices (masked serials) and 30-day incident
-- counts. No names, emails, member identities, invitation addresses or alert details.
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
    'incidents30d', (select jsonb_build_object('real', count(*) filter (where public.alert_provenance(e.is_simulation, e.details) = 'real'),
        'testMode', count(*) filter (where public.alert_provenance(e.is_simulation, e.details) = 'test_mode'),
        'practice', count(*) filter (where e.is_simulation), 'activeNow', count(*) filter (where e.status = 'active'))
        from public.alert_events e where e.household_id = hid and e.started_at > now() - interval '30 days'))
    into out from public.households x where x.id = hid;
  return out;
end $$;

-- ================================================================ connectivity evidence
-- Per device and complete hour: coverage summaries only (no sensor values). The caller stitches
-- hours exactly like household analytics (domain/rollup.ts); hours still awaiting aggregation are
-- returned by platform_pending_hours() and reported as "pending evidence", never as downtime.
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
   order by h.device_id, h.hour_start
   limit 400000;
end $$;

-- Paired physical devices that the connectivity analysis covers (including those with no readings).
create or replace function public.platform_paired_devices()
returns table (device_id uuid, household_ref text, is_demonstration boolean, paired_at timestamptz, evidence_window_s int, firmware text, last_seen_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  select v.id, public.household_ref(v.household_id), x.is_demonstration, v.paired_at, public.evidence_window_s(s.sample_interval_ms), v.firmware_version, v.last_seen_at
    from public.devices v join public.households x on x.id = v.household_id left join public.device_status s on s.device_id = v.id
   where v.kind = 'physical' and v.state = 'active'
   order by v.paired_at
   limit 2000;
end $$;

-- ================================================================ incidents (aggregate)
-- Counts per IST day, provenance, severity and type. One alert_events row is one incident.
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
   where e.started_at >= p_from and e.started_at < p_to
   group by 1, 2, 3, 4, 5;
end $$;

-- Platform acknowledgement timing for real, non-demonstration incidents. Small-cohort rule: the
-- timing figures are NULL (suppressed) unless at least 5 incidents from at least 3 households.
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
       and public.alert_provenance(e.is_simulation, e.details) = 'real')
  select count(*)::int, count(d)::int, count(distinct household_id)::int,
         percentile_cont(0.5) within group (order by greatest(0, date_part('epoch', d))) filter (where d is not null),
         percentile_cont(0.9) within group (order by greatest(0, date_part('epoch', d))) filter (where d is not null)
    into n, k, hh, med, p90 from a;
  incidents := n; acknowledged := k; households := hh; suppressed := (n < 5 or hh < 3);
  median_s := case when suppressed then null else med end; p90_s := case when suppressed then null else p90 end;
  return next;
end $$;

-- ================================================================ notifications (aggregate)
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
         where l.created_at >= p_from and l.created_at < p_to
         group by 1, 2, 3, 4, 5) r), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(r order by r.day_ist) from (
        select (l.created_at at time zone 'Asia/Kolkata')::date as day_ist, count(*) filter (where l.status = 'sent')::int accepted,
               count(*) filter (where l.status = 'failed')::int failed, count(*) filter (where l.status = 'skipped')::int skipped
          from public.notification_logs l where l.channel = 'push' and l.created_at >= p_from and l.created_at < p_to group by 1) r), '[]'::jsonb),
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

-- ================================================================ research (consent at query time)
alter table public.research_exports add column if not exists purpose text check (char_length(purpose) <= 300);
alter table public.research_exports add column if not exists dataset text;
alter table public.research_exports add column if not exists range_from timestamptz;
alter table public.research_exports add column if not exists range_to timestamptz;
alter table public.research_exports add column if not exists details jsonb not null default '{}'::jsonb;

-- Eligible = household research_consent is true NOW, household not archived, not a demonstration
-- household. Counts come from hourly summaries of complete, processed hours.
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
    'eligible', (select jsonb_build_object('devices', count(distinct h.device_id), 'hours', count(*), 'readings', coalesce(sum(h.readings), 0),
        'validGas', coalesce(sum(h.valid_gas), 0), 'deviceTest', coalesce(sum(h.device_test), 0), 'validEnv', coalesce(sum(h.t_n), 0),
        'mq6Valid', coalesce(sum(h.mq6_n), 0), 'mq2Valid', coalesce(sum(h.mq2_n), 0), 'humidityValid', coalesce(sum(h.h_n), 0),
        'first', min(h.hour_start), 'last', max(h.hour_start))
        from public.sensor_hourly h join public.households x on x.id = h.household_id
       where x.research_consent and x.archived_at is null and not x.is_demonstration and h.hour_start >= p_from and h.hour_start < p_to),
    'notEligible', (select jsonb_build_object('readings', coalesce(sum(h.readings), 0), 'demonstrationReadings', coalesce(sum(h.readings) filter (where x.is_demonstration), 0))
        from public.sensor_hourly h join public.households x on x.id = h.household_id
       where not (x.research_consent and x.archived_at is null and not x.is_demonstration) and h.hour_start >= p_from and h.hour_start < p_to),
    'pendingHours', (select count(*) from public.sensor_hourly_dirty d where d.hour_start >= p_from and d.hour_start < p_to),
    'lab', (select jsonb_build_object('readings', count(*), 'sessions', count(distinct r.session_id))
        from public.sensor_readings r where r.household_id is null and r.sampled_at >= p_from and r.sampled_at < p_to),
    'practiceReadings', (select count(*) from public.simulation_readings r where r.sampled_at >= p_from and r.sampled_at < p_to),
    'exports', coalesce((select jsonb_agg(e order by e.created_at desc) from (
        select re.id, re.created_at, re.dataset, re.purpose, re.row_count, re.range_from, re.range_to, re.anonymized
          from public.research_exports re order by re.created_at desc limit 20) e), '[]'::jsonb))
    into out;
  return out;
end $$;

-- Hourly research dataset (pseudonymised). Only consenting, non-archived, non-demonstration
-- households; hours containing any device-test reading are excluded; device keys are salted
-- hashes that change with every export (not linkable across exports); no household or person
-- identifiers; hour precision only. The export is recorded with its purpose. Bounded to 50,000 rows.
create or replace function public.platform_research_dataset(p_from timestamptz, p_to timestamptz, p_purpose text)
returns table (device_key text, hour_start timestamptz, readings int, valid_gas int,
  mq6_min int, mq6_max int, mq6_avg numeric, mq2_min int, mq2_max int, mq2_avg numeric,
  t_min numeric, t_max numeric, t_avg numeric, h_min numeric, h_max numeric, h_avg numeric, connected_s numeric, monitored_s numeric)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare salt text := encode(gen_random_bytes_compat(), 'hex'); n int; excluded int;
begin
  perform public.assert_system_admin();
  perform public.assert_period(p_from, p_to);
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

-- 16 random bytes without pgcrypto (gen_random_uuid() is core PostgreSQL 13+)
create or replace function public.gen_random_bytes_compat() returns bytea
language sql volatile set search_path = public, pg_temp as $$
  select decode(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'hex')
$$;

-- ================================================================ health and storage
create or replace function public.platform_database_info() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.assert_system_admin();
  select jsonb_build_object(
    'databaseBytes', pg_database_size(current_database()),
    'migrations', (select count(*) from jk_meta.migrations),
    'latestMigration', (select name from jk_meta.migrations order by name desc limit 1),
    'latestMigrationAt', (select applied_at from jk_meta.migrations order by name desc limit 1),
    'serverVersion', current_setting('server_version'),
    'tables', (select jsonb_object_agg(c.relname, jsonb_build_object('bytes', pg_total_relation_size(c.oid), 'estimatedRows', greatest(c.reltuples, 0)::bigint))
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
         and c.relname in ('sensor_readings', 'sensor_hourly', 'sensor_hourly_dirty', 'simulation_readings', 'alert_events', 'audit_logs', 'notification_logs', 'device_commands')))
    into out;
  return out;
exception when undefined_table then
  return jsonb_build_object('databaseBytes', pg_database_size(current_database()), 'migrations', null);
end $$;

-- ================================================================ device credential state
-- Whether a device has a live credential and an unexpired pairing code, and when they were issued.
-- Never the secret hash or the code hash.
create or replace function public.platform_device_credential_state(p_device uuid)
returns table (has_live_credential boolean, credential_issued_at timestamptz, credentials_revoked int, pairing_code_pending boolean, pairing_code_expires_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_system_admin();
  return query
  select exists (select 1 from public.device_credentials c where c.device_id = p_device and c.revoked_at is null),
         (select max(c.created_at) from public.device_credentials c where c.device_id = p_device and c.revoked_at is null),
         (select count(*)::int from public.device_credentials c where c.device_id = p_device and c.revoked_at is not null),
         exists (select 1 from public.device_pairing_tokens t where t.device_id = p_device and t.consumed_at is null and t.expires_at > now()),
         (select max(t.expires_at) from public.device_pairing_tokens t where t.device_id = p_device and t.consumed_at is null and t.expires_at > now());
end $$;
revoke execute on function public.platform_device_credential_state(uuid) from public, anon;
grant execute on function public.platform_device_credential_state(uuid) to authenticated;

-- ================================================================ grants
revoke execute on function public.household_ref(uuid), public.assert_system_admin(), public.assert_period(timestamptz, timestamptz),
  public.alert_provenance(boolean, jsonb), public.platform_overview(), public.platform_households(text, text, text, text, int, int),
  public.platform_household_detail(text), public.platform_device_hours(timestamptz, timestamptz), public.platform_paired_devices(),
  public.platform_incident_counts(timestamptz, timestamptz), public.platform_ack_summary(timestamptz, timestamptz),
  public.platform_notification_stats(timestamptz, timestamptz), public.platform_research_summary(timestamptz, timestamptz),
  public.platform_research_dataset(timestamptz, timestamptz, text), public.gen_random_bytes_compat(), public.platform_database_info() from public, anon;
grant execute on function public.household_ref(uuid), public.alert_provenance(boolean, jsonb), public.platform_overview(),
  public.platform_households(text, text, text, text, int, int), public.platform_household_detail(text),
  public.platform_device_hours(timestamptz, timestamptz), public.platform_paired_devices(),
  public.platform_incident_counts(timestamptz, timestamptz), public.platform_ack_summary(timestamptz, timestamptz),
  public.platform_notification_stats(timestamptz, timestamptz), public.platform_research_summary(timestamptz, timestamptz),
  public.platform_research_dataset(timestamptz, timestamptz, text), public.platform_database_info() to authenticated;
-- system administrators read the platform columns of research_exports (already: exports_read policy)
grant select on public.research_exports to authenticated;
