-- Helpers, integrity triggers, business functions and RLS policies.

-- ---------------------------------------------------------------- helpers
create or replace function public.current_household_id() returns uuid
language sql stable security definer set search_path = public as $$
  select household_id from public.household_members where user_id = auth.uid()
$$;

create or replace function public.is_household_member(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.household_members where household_id = hid and user_id = auth.uid())
$$;

create or replace function public.is_household_admin(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.household_members
                 where household_id = hid and user_id = auth.uid() and role = 'admin')
$$;

create or replace function public.is_system_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and system_role = 'system_admin')
$$;

create or replace function public.audit(p_action text, p_household uuid, p_target_type text,
                                        p_target_id text, p_details jsonb default '{}', p_outcome text default 'ok')
returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details, outcome)
  values (auth.uid(), case when auth.uid() is null then 'system' else 'user' end,
          p_household, p_action, p_target_type, p_target_id, coalesce(p_details, '{}'), p_outcome)
$$;

create or replace function public.raise_app(code text) returns void language plpgsql as $$
begin raise exception using message = code, errcode = 'P0001'; end $$;

-- ---------------------------------------------------------------- profile bootstrap
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, display_name, locale)
  values (new.id, coalesce(new.email, ''),
          left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1)), 80),
          case when new.raw_user_meta_data ->> 'locale' in ('en', 'kn', 'hi') then new.raw_user_meta_data ->> 'locale' else 'en' end)
  on conflict (id) do nothing;
  insert into public.user_preferences (user_id) values (new.id) on conflict do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- integrity triggers
-- Hard cap: 4 accounts per household, enforced for every insert path.
create or replace function public.enforce_member_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform 1 from public.households where id = new.household_id for update;
  select count(*) into n from public.household_members where household_id = new.household_id;
  if n >= 4 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
  return new;
end $$;
create trigger household_member_cap before insert on public.household_members
  for each row execute function public.enforce_member_cap();

-- Real telemetry may only come from physical devices.
create or replace function public.enforce_reading_device_kind() returns trigger
language plpgsql security definer set search_path = public as $$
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

-- Commands and alerts: is_simulation must match the device kind, so a simulated command
-- can never be routed to a physical device and vice versa.
create or replace function public.enforce_sim_flag() returns trigger
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.devices where id = new.device_id and kind = 'virtual') then
    perform public.raise_app('SIMULATION_ISOLATION');
  end if;
  return new;
end $$;
create trigger simulation_sessions_virtual_only before insert on public.simulation_sessions
  for each row execute function public.enforce_sim_session_device();

-- Command state machine: only forward transitions are allowed.
create or replace function public.enforce_command_transition() returns trigger
language plpgsql as $$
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

-- ---------------------------------------------------------------- household functions
create or replace function public.create_household(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare hid uuid; uid uuid := auth.uid();
begin
  if uid is null then perform public.raise_app('NOT_AUTHENTICATED'); end if;
  if exists (select 1 from public.household_members where user_id = uid) then perform public.raise_app('ALREADY_IN_HOUSEHOLD'); end if;
  insert into public.households (name, created_by) values (trim(p_name), uid) returning id into hid;
  insert into public.household_members (household_id, user_id, role) values (hid, uid, 'admin');
  perform public.audit('household.create', hid, 'household', hid::text);
  return hid;
end $$;

create or replace function public.create_invitation(p_household uuid, p_email text, p_token_hash text, p_ttl_hours int default 72)
returns uuid language plpgsql security definer set search_path = public as $$
declare inv uuid; members int; pending int; em citext := lower(trim(p_email));
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  if p_ttl_hours not between 1 and 168 then perform public.raise_app('INVALID_TTL'); end if;
  -- serialise all invitation/acceptance work for this household
  perform 1 from public.households where id = p_household for update;
  update public.household_invitations set status = 'expired'
    where household_id = p_household and status = 'pending' and expires_at <= now();
  if exists (select 1 from public.household_members m join public.profiles p on p.id = m.user_id
             where m.household_id = p_household and p.email = em) then
    perform public.raise_app('ALREADY_MEMBER');
  end if;
  if exists (select 1 from public.household_invitations where household_id = p_household and email = em and status = 'pending') then
    perform public.raise_app('DUPLICATE_INVITATION');
  end if;
  select count(*) into members from public.household_members where household_id = p_household;
  select count(*) into pending from public.household_invitations where household_id = p_household and status = 'pending';
  if members + pending >= 4 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
  insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
    values (p_household, em, p_token_hash, auth.uid(), now() + make_interval(hours => p_ttl_hours))
    returning id into inv;
  perform public.audit('invitation.create', p_household, 'invitation', inv::text, jsonb_build_object('email_domain', split_part(em, '@', 2)));
  return inv;
end $$;

create or replace function public.revoke_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select household_id into hid from public.household_invitations where id = p_invitation;
  if hid is null or not public.is_household_admin(hid) then perform public.raise_app('FORBIDDEN'); end if;
  update public.household_invitations set status = 'revoked' where id = p_invitation and status = 'pending';
  perform public.audit('invitation.revoke', hid, 'invitation', p_invitation::text);
end $$;

-- Returns a non-sensitive preview so the invitee sees which household they are joining.
create or replace function public.preview_invitation(p_token_hash text)
returns table (household_name text, email citext, status public.invitation_status, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select h.name, i.email, case when i.status = 'pending' and i.expires_at <= now() then 'expired'::public.invitation_status else i.status end, i.expires_at
  from public.household_invitations i join public.households h on h.id = i.household_id
  where i.token_hash = p_token_hash
$$;

create or replace function public.accept_invitation(p_token_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv public.household_invitations; uid uuid := auth.uid(); u_email text; u_confirmed timestamptz;
begin
  if uid is null then perform public.raise_app('NOT_AUTHENTICATED'); end if;
  select * into inv from public.household_invitations where token_hash = p_token_hash;
  if inv.id is null then perform public.raise_app('INVITATION_NOT_FOUND'); end if;
  perform 1 from public.households where id = inv.household_id for update;
  select * into inv from public.household_invitations where id = inv.id for update;  -- re-read under lock
  if inv.status <> 'pending' then perform public.raise_app('INVITATION_NOT_PENDING'); end if;
  if inv.expires_at <= now() then
    update public.household_invitations set status = 'expired' where id = inv.id;
    perform public.raise_app('INVITATION_EXPIRED');
  end if;
  select email, email_confirmed_at into u_email, u_confirmed from auth.users where id = uid;
  if u_confirmed is null then perform public.raise_app('EMAIL_NOT_VERIFIED'); end if;
  if lower(u_email) <> lower(inv.email::text) then
    perform public.raise_app('INVITATION_EMAIL_MISMATCH');
  end if;
  if exists (select 1 from public.household_members where user_id = uid) then perform public.raise_app('ALREADY_IN_HOUSEHOLD'); end if;
  insert into public.household_members (household_id, user_id, role) values (inv.household_id, uid, 'member');
  update public.household_invitations set status = 'accepted', accepted_by = uid, accepted_at = now() where id = inv.id;
  perform public.audit('invitation.accept', inv.household_id, 'invitation', inv.id::text);
  return inv.household_id;
end $$;

create or replace function public.remove_member(p_household uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  if p_user = auth.uid() then perform public.raise_app('ADMIN_CANNOT_REMOVE_SELF'); end if;
  delete from public.household_members where household_id = p_household and user_id = p_user and role = 'member';
  if not found then perform public.raise_app('MEMBER_NOT_FOUND'); end if;
  update public.notification_subscriptions set revoked_at = now() where user_id = p_user and revoked_at is null;
  perform public.audit('member.remove', p_household, 'user', p_user::text);
end $$;

create or replace function public.leave_household() returns void
language plpgsql security definer set search_path = public as $$
declare m public.household_members; others int;
begin
  select * into m from public.household_members where user_id = auth.uid();
  if m.user_id is null then perform public.raise_app('NOT_IN_HOUSEHOLD'); end if;
  perform 1 from public.households where id = m.household_id for update;
  if m.role = 'admin' then
    select count(*) into others from public.household_members where household_id = m.household_id and user_id <> m.user_id;
    if others > 0 then perform public.raise_app('TRANSFER_REQUIRED'); end if;
    -- last person out: release devices so they can be paired again, then dissolve
    update public.devices set household_id = null, state = case when kind = 'virtual' then 'revoked' else 'unpaired' end
      where household_id = m.household_id;
    perform public.audit('household.dissolve', null, 'household', m.household_id::text);
    delete from public.households where id = m.household_id;
  else
    delete from public.household_members where household_id = m.household_id and user_id = m.user_id;
    perform public.audit('member.leave', m.household_id, 'user', m.user_id::text);
  end if;
end $$;

create or replace function public.transfer_admin(p_household uuid, p_new_admin uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  perform 1 from public.households where id = p_household for update;
  if not exists (select 1 from public.household_members where household_id = p_household and user_id = p_new_admin and role = 'member') then
    perform public.raise_app('MEMBER_NOT_FOUND');
  end if;
  update public.household_members set role = 'member' where household_id = p_household and user_id = auth.uid();
  update public.household_members set role = 'admin' where household_id = p_household and user_id = p_new_admin;
  perform public.audit('household.transfer_admin', p_household, 'user', p_new_admin::text);
end $$;

-- ---------------------------------------------------------------- device functions
create or replace function public.pair_device(p_household uuid, p_code_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare tok public.device_pairing_tokens; dev public.devices; recent int;
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  select count(*) into recent from public.pairing_attempts
    where user_id = auth.uid() and success = false and attempted_at > now() - interval '15 minutes';
  if recent >= 5 then perform public.raise_app('RATE_LIMITED'); end if;
  select * into tok from public.device_pairing_tokens where code_hash = p_code_hash for update;
  if tok.id is null or tok.consumed_at is not null or tok.expires_at <= now() then
    insert into public.pairing_attempts (user_id, success) values (auth.uid(), false);
    return null;   -- caller shows a generic "code invalid or expired" message
  end if;
  select * into dev from public.devices where id = tok.device_id for update;
  if dev.state = 'revoked' then return null; end if;
  if dev.household_id is not null then perform public.raise_app('DEVICE_ALREADY_PAIRED'); end if;
  if exists (select 1 from public.devices where household_id = p_household and kind = dev.kind and state = 'active') then
    perform public.raise_app('HOUSEHOLD_HAS_DEVICE');
  end if;
  update public.devices set household_id = p_household, state = 'active', paired_at = now() where id = dev.id;
  update public.device_pairing_tokens set consumed_at = now(), consumed_by = auth.uid() where id = tok.id;
  update public.device_status set household_id = p_household where device_id = dev.id;
  insert into public.pairing_attempts (user_id, success) values (auth.uid(), true);
  perform public.audit('device.pair', p_household, 'device', dev.id::text);
  return dev.id;
end $$;

create or replace function public.create_virtual_device(p_household uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare did uuid;
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  select id into did from public.devices where household_id = p_household and kind = 'virtual' and state = 'active';
  if did is not null then return did; end if;
  insert into public.devices (serial, household_id, kind, state, name, firmware_version, paired_at)
    values ('JK-V' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)), p_household, 'virtual', 'active',
            'Virtual demo sensor', 'virtual-1.0', now())
    returning id into did;
  insert into public.device_status (device_id, household_id, mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold,
                                    mq6_valid, mq2_valid, dht22_valid, valve_reported, valve_mode, sample_interval_ms)
    values (did, p_household, 239, 775, 339, 1007, true, true, true, 'open', 'simulated', 2500);
  perform public.audit('device.create_virtual', p_household, 'device', did::text);
  return did;
end $$;

create or replace function public.rename_device(p_device uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select household_id into hid from public.devices where id = p_device;
  if hid is null or not public.is_household_admin(hid) then perform public.raise_app('FORBIDDEN'); end if;
  update public.devices set name = trim(p_name) where id = p_device;
  perform public.audit('device.rename', hid, 'device', p_device::text);
end $$;

-- Household admin releases a device (replacement workflow). The device credential is
-- revoked so the old unit cannot keep posting into this household.
create or replace function public.unpair_device(p_device uuid) returns void
language plpgsql security definer set search_path = public as $$
declare dev public.devices;
begin
  select * into dev from public.devices where id = p_device for update;
  if dev.household_id is null or not public.is_household_admin(dev.household_id) then perform public.raise_app('FORBIDDEN'); end if;
  update public.devices set household_id = null,
         state = case when kind = 'virtual' then 'revoked'::public.device_state else 'unpaired'::public.device_state end
    where id = p_device;
  update public.device_credentials set revoked_at = now() where device_id = p_device and revoked_at is null;
  update public.device_status set household_id = null where device_id = p_device;
  update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = 'device_unpaired'
    where device_id = p_device and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED');
  perform public.audit('device.unpair', dev.household_id, 'device', p_device::text);
end $$;

-- ---------------------------------------------------------------- alerts & commands
create or replace function public.acknowledge_alert(p_alert uuid) returns void
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select household_id into hid from public.alert_events where id = p_alert;
  if hid is null or not public.is_household_member(hid) then perform public.raise_app('FORBIDDEN'); end if;
  insert into public.alert_acknowledgements (alert_id, user_id) values (p_alert, auth.uid()) on conflict do nothing;
  perform public.audit('alert.acknowledge', hid, 'alert', p_alert::text);
  -- acknowledgement never resolves the alert or cancels protection
end $$;

-- Idempotent: concurrent or repeated requests for the same device return the one open command.
create or replace function public.request_shutoff(p_device uuid, p_idempotency_key text, p_alert uuid default null)
returns public.device_commands
language plpgsql security definer set search_path = public as $$
declare dev public.devices; cmd public.device_commands;
begin
  select * into dev from public.devices where id = p_device;
  if dev.id is null or dev.household_id is null or dev.state <> 'active' or not public.is_household_member(dev.household_id) then
    perform public.raise_app('FORBIDDEN');  -- rejection is audited by the API layer (this tx rolls back)
  end if;
  perform 1 from public.devices where id = p_device for update;  -- serialise per device
  update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = 'expired'
    where device_id = p_device and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED') and expires_at <= now();
  select * into cmd from public.device_commands where device_id = p_device and idempotency_key = p_idempotency_key;
  if cmd.id is not null then return cmd; end if;
  select * into cmd from public.device_commands
    where device_id = p_device and command_type = 'SHUT_OFF' and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED');
  if cmd.id is not null then return cmd; end if;
  insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, requested_by, alert_id, expires_at)
    values (dev.household_id, p_device, dev.kind = 'virtual', p_idempotency_key, auth.uid(), p_alert, now() + interval '2 minutes')
    returning * into cmd;
  update public.device_commands set status = 'AUTHORIZED', authorized_at = now() where id = cmd.id;
  update public.device_commands set status = 'QUEUED', queued_at = now() where id = cmd.id returning * into cmd;
  perform public.audit('command.request', dev.household_id, 'command', cmd.id::text,
                       jsonb_build_object('simulation', cmd.is_simulation));
  return cmd;
end $$;

-- Data retention for free-tier storage. Keeps readings that belong to sessions marked
-- keep_high_resolution. Run from a scheduled job or the system admin console.
create or replace function public.purge_old_readings(p_days int default 30) returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if auth.uid() is not null and not public.is_system_admin() then perform public.raise_app('FORBIDDEN'); end if;
  delete from public.sensor_readings r
   where r.sampled_at < now() - make_interval(days => p_days)
     and not exists (select 1 from public.test_sessions s where s.id = r.session_id and s.keep_high_resolution);
  get diagnostics n = row_count;
  delete from public.simulation_sessions where ended_at < now() - make_interval(days => p_days);
  delete from public.rate_limits where window_start < now() - interval '1 day';
  perform public.audit('retention.purge', null, 'sensor_readings', null, jsonb_build_object('deleted', n, 'days', p_days));
  return n;
end $$;

-- ---------------------------------------------------------------- timeline view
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

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.user_preferences enable row level security;
alter table public.tutorial_progress enable row level security;
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.household_invitations enable row level security;
alter table public.devices enable row level security;
alter table public.device_credentials enable row level security;
alter table public.device_pairing_tokens enable row level security;
alter table public.pairing_attempts enable row level security;
alter table public.device_status enable row level security;
alter table public.test_sessions enable row level security;
alter table public.sensor_readings enable row level security;
alter table public.calibration_history enable row level security;
alter table public.alert_events enable row level security;
alter table public.alert_acknowledgements enable row level security;
alter table public.device_commands enable row level security;
alter table public.command_acknowledgements enable row level security;
alter table public.notification_subscriptions enable row level security;
alter table public.notification_logs enable row level security;
alter table public.simulation_sessions enable row level security;
alter table public.simulation_readings enable row level security;
alter table public.simulation_events enable row level security;
alter table public.experiment_labels enable row level security;
alter table public.model_registry enable row level security;
alter table public.model_predictions enable row level security;
alter table public.research_exports enable row level security;
alter table public.audit_logs enable row level security;
alter table public.rate_limits enable row level security;

-- Start from nothing, then grant what each role needs.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon;
grant usage on schema public to anon, authenticated;

grant select on public.profiles, public.user_preferences, public.tutorial_progress, public.households,
  public.household_members, public.household_invitations, public.devices, public.device_status,
  public.test_sessions, public.sensor_readings, public.calibration_history, public.alert_events,
  public.alert_acknowledgements, public.device_commands, public.command_acknowledgements,
  public.notification_logs, public.simulation_sessions, public.simulation_readings, public.simulation_events,
  public.experiment_labels, public.model_registry, public.model_predictions, public.research_exports,
  public.audit_logs, public.household_timeline to authenticated;
grant update (display_name, locale) on public.profiles to authenticated;
grant insert, update on public.user_preferences, public.tutorial_progress to authenticated;
grant delete on public.tutorial_progress to authenticated;
grant usage, select on all sequences in schema public to authenticated;

grant execute on function public.create_household(text), public.create_invitation(uuid, text, text, int),
  public.revoke_invitation(uuid), public.preview_invitation(text), public.accept_invitation(text),
  public.remove_member(uuid, uuid), public.leave_household(), public.transfer_admin(uuid, uuid),
  public.pair_device(uuid, text), public.create_virtual_device(uuid), public.rename_device(uuid, text),
  public.unpair_device(uuid), public.acknowledge_alert(uuid), public.request_shutoff(uuid, text, uuid),
  public.purge_old_readings(int), public.current_household_id(), public.is_household_member(uuid),
  public.is_household_admin(uuid), public.is_system_admin()
  to authenticated;

-- profiles: yourself, plus people in your household
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or exists (
    select 1 from public.household_members a join public.household_members b on a.household_id = b.household_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy prefs_self on public.user_preferences for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy tutorial_self on public.tutorial_progress for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy households_member on public.households for select to authenticated
  using (public.is_household_member(id));
create policy members_member on public.household_members for select to authenticated
  using (public.is_household_member(household_id));
create policy invitations_admin on public.household_invitations for select to authenticated
  using (public.is_household_admin(household_id));

-- devices & status: household members see their own; system admins see device-level
-- engineering data but not household personal data.
create policy devices_read on public.devices for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id)) or public.is_system_admin());
create policy device_status_read on public.device_status for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id)) or public.is_system_admin());

create policy readings_read on public.sensor_readings for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id)) or public.is_system_admin());
create policy calibration_read on public.calibration_history for select to authenticated
  using (public.is_system_admin());
create policy sessions_read on public.test_sessions for select to authenticated
  using (public.is_system_admin());
create policy labels_read on public.experiment_labels for select to authenticated using (public.is_system_admin());
create policy models_read on public.model_registry for select to authenticated using (public.is_system_admin());
create policy predictions_read on public.model_predictions for select to authenticated using (public.is_system_admin());
create policy exports_read on public.research_exports for select to authenticated using (public.is_system_admin());
create policy audit_read on public.audit_logs for select to authenticated
  using (public.is_system_admin() or (household_id is not null and public.is_household_admin(household_id)));

create policy alerts_read on public.alert_events for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id)) or public.is_system_admin());
create policy acks_read on public.alert_acknowledgements for select to authenticated
  using (exists (select 1 from public.alert_events e where e.id = alert_id and e.household_id is not null
                 and public.is_household_member(e.household_id)));
create policy commands_read on public.device_commands for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id)) or public.is_system_admin());
create policy command_acks_read on public.command_acknowledgements for select to authenticated
  using (exists (select 1 from public.device_commands c where c.id = command_id
                 and ((c.household_id is not null and public.is_household_member(c.household_id)) or public.is_system_admin())));
create policy notif_logs_read on public.notification_logs for select to authenticated
  using (user_id = auth.uid() or public.is_system_admin()
         or (household_id is not null and public.is_household_admin(household_id)));

create policy sim_sessions_read on public.simulation_sessions for select to authenticated
  using ((household_id is not null and public.is_household_member(household_id))
         or (household_id is null and public.is_system_admin()));
create policy sim_readings_read on public.simulation_readings for select to authenticated
  using (exists (select 1 from public.simulation_sessions s where s.id = session_id
                 and ((s.household_id is not null and public.is_household_member(s.household_id))
                      or (s.household_id is null and public.is_system_admin()))));
create policy sim_events_read on public.simulation_events for select to authenticated
  using (exists (select 1 from public.simulation_sessions s where s.id = session_id
                 and ((s.household_id is not null and public.is_household_member(s.household_id))
                      or (s.household_id is null and public.is_system_admin()))));
-- device_credentials, device_pairing_tokens, pairing_attempts, notification_subscriptions,
-- rate_limits: no policies -> no access for authenticated. Server code only.
