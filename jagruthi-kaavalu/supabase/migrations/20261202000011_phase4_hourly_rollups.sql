-- Phase 4: hourly telemetry rollups (design: docs/architecture/PHASE4_HOURLY_ROLLUP_DESIGN.md,
-- implementation: docs/architecture/HOURLY_ROLLUP_IMPLEMENTATION.md). Forward-only: raw
-- readings are never modified; no existing table, column or policy is changed.
--
-- Hours are IST hours: date_bin('1 hour', sampled_at, '2000-01-01 00:00+05:30'), the same origin
-- as the analytics repository, so IST days are whole hours.
-- Only household-owned physical readings (sensor_readings.household_id NOT NULL) are summarised;
-- the household is taken from the READING row (provenance at ingestion), so a device that moves
-- to another household mid-hour produces two separate buckets. Practice data stays raw.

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

-- ================================================================ 7. retention that respects rollups
-- Deletes raw household readings older than p_days, at most p_batch rows per call, and ONLY for
-- hours that are already summarised and not awaiting (re)aggregation, and only inside history
-- that the backfill has enqueued. Readings of keep_high_resolution test sessions are kept.
-- Unassigned readings (no household) are never summarised and keep the previous 30-day rule.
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
     where r.sampled_at < c
       and not exists (select 1 from public.test_sessions s where s.id = r.session_id and s.keep_high_resolution)) x;
  if not p_dry_run and e > 0 then
    delete from public.sensor_readings where id in (
      select r.id from public.sensor_readings r
       where r.sampled_at < c
         and not exists (select 1 from public.test_sessions s where s.id = r.session_id and s.keep_high_resolution)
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

-- Hourly summaries are kept longer than raw readings (default 400 days), then deleted in batches.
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

-- The existing console retention (purge_old_readings, SECURITY DEFINER, system administrators)
-- now applies the same safety rule: raw household readings are deleted only when summarised.
create or replace function public.purge_old_readings(p_days int default 30) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare n bigint;
begin
  if auth.uid() is not null and not public.is_system_admin() then perform public.raise_app('FORBIDDEN'); end if;
  select deleted into n from public.purge_raw_telemetry(greatest(p_days, 7), 500000, false);
  delete from public.simulation_sessions where ended_at < now() - make_interval(days => p_days);
  delete from public.rate_limits where window_start < now() - interval '1 day';
  perform public.audit('retention.purge', null, 'sensor_readings', null, jsonb_build_object('deleted', n, 'days', p_days));
  return n;
end $$;

-- ================================================================ 8. RLS and grants
alter table public.sensor_hourly enable row level security;
alter table public.sensor_hourly_dirty enable row level security;
alter table public.rollup_state enable row level security;
alter table public.maintenance_runs enable row level security;
revoke all on public.sensor_hourly, public.sensor_hourly_dirty, public.rollup_state, public.maintenance_runs from anon, authenticated, public;

-- Household members read their own household's summaries (same once-per-query form as
-- readings_read). System administrators do not read summaries directly (sensor values are
-- household data); platform pages use the operational functions of migration 0012.
grant select on public.sensor_hourly to authenticated;
drop policy if exists sensor_hourly_read on public.sensor_hourly;
create policy sensor_hourly_read on public.sensor_hourly for select to authenticated
  using (household_id = (select public.current_household_id()));
-- Dirty marks and state contain no sensor values: household members need them to decide which
-- hours must be read raw; system administrators need them for maintenance status.
grant select on public.sensor_hourly_dirty, public.rollup_state to authenticated;
drop policy if exists dirty_read on public.sensor_hourly_dirty;
create policy dirty_read on public.sensor_hourly_dirty for select to authenticated
  using (household_id = (select public.current_household_id()) or (select public.is_system_admin()));
drop policy if exists rollup_state_read on public.rollup_state;
create policy rollup_state_read on public.rollup_state for select to authenticated using (true);
grant select on public.maintenance_runs to authenticated;
drop policy if exists maintenance_runs_read on public.maintenance_runs;
create policy maintenance_runs_read on public.maintenance_runs for select to authenticated using ((select public.is_system_admin()));

-- jk_maintenance: read raw readings and device intervals, write the rollup tables, delete raw
-- readings through the guarded retention function. No access to people, sessions or secrets.
grant usage on schema public to jk_maintenance;
grant select on public.sensor_readings to jk_maintenance;
-- column-level: existence and the sample interval only (no household names, people or secrets)
grant select (id) on public.households to jk_maintenance;
grant select (device_id, sample_interval_ms) on public.device_status to jk_maintenance;
grant select (id, keep_high_resolution) on public.test_sessions to jk_maintenance;
grant delete on public.sensor_readings to jk_maintenance;
grant select, insert, update, delete on public.sensor_hourly, public.sensor_hourly_dirty to jk_maintenance;
grant select, update on public.rollup_state to jk_maintenance;
grant select, insert, update on public.maintenance_runs to jk_maintenance;
grant usage on sequence public.maintenance_runs_id_seq to jk_maintenance;
grant insert on public.audit_logs to jk_maintenance;
grant usage on sequence public.audit_logs_id_seq to jk_maintenance;
do $$ declare t text; begin
  foreach t in array array['device_status', 'households', 'test_sessions', 'sensor_hourly', 'sensor_hourly_dirty', 'rollup_state', 'maintenance_runs'] loop
    execute format('drop policy if exists %I on public.%I', t || '_jk_maintenance', t);
    execute format('create policy %I on public.%I for all to jk_maintenance using (true) with check (true)', t || '_jk_maintenance', t);
  end loop;
end $$;
-- raw readings: read all; delete only readings older than 7 days (a floor enforced by the database,
-- whatever retention period a caller passes)
drop policy if exists sensor_readings_jk_maintenance_read on public.sensor_readings;
create policy sensor_readings_jk_maintenance_read on public.sensor_readings for select to jk_maintenance using (true);
drop policy if exists sensor_readings_jk_maintenance_delete on public.sensor_readings;
create policy sensor_readings_jk_maintenance_delete on public.sensor_readings for delete to jk_maintenance
  using (sampled_at < now() - interval '7 days');
drop policy if exists audit_logs_jk_maintenance_insert on public.audit_logs;
create policy audit_logs_jk_maintenance_insert on public.audit_logs for insert to jk_maintenance with check (true);

revoke execute on function public.evidence_window_s(int), public.sensor_readings_mark_dirty(),
  public.sensor_hour_summaries(uuid, uuid, timestamptz, timestamptz, int, timestamptz, timestamptz),
  public.rollup_process_batch(int), public.rollup_mark_window_changes(int), public.rollup_backfill_enqueue(interval, boolean),
  public.rollup_reprocess(timestamptz, timestamptz, uuid, boolean), public.purge_raw_telemetry(int, int, boolean),
  public.purge_hourly_rollups(int, int, boolean) from public, anon;
grant execute on function public.evidence_window_s(int), public.raise_app(text),
  public.sensor_hour_summaries(uuid, uuid, timestamptz, timestamptz, int, timestamptz, timestamptz),
  public.rollup_process_batch(int), public.rollup_mark_window_changes(int), public.rollup_backfill_enqueue(interval, boolean),
  public.rollup_reprocess(timestamptz, timestamptz, uuid, boolean), public.purge_raw_telemetry(int, int, boolean),
  public.purge_hourly_rollups(int, int, boolean) to jk_maintenance;
-- the analytics service (role authenticated) summarises raw hours with the same function
grant execute on function public.evidence_window_s(int),
  public.sensor_hour_summaries(uuid, uuid, timestamptz, timestamptz, int, timestamptz, timestamptz) to authenticated;
