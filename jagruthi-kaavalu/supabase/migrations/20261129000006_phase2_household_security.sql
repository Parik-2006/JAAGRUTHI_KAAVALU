-- Phase 2: household seats, administrator transfer by acceptance, household archiving,
-- invitation lifecycle, append-only audit log, cross-table household consistency and
-- function-privilege hygiene. Forward-only; safe on a database created with migrations 1-5.
-- Nothing here deletes or rewrites existing households, members, invitations or devices.

-- ================================================================ 1. privilege hygiene
-- Postgres grants EXECUTE on new functions to PUBLIC. Migration 2 revoked that once, but
-- functions created later (migrations 3-4) were executable by `anon`. Close it for good.
alter default privileges in schema public revoke execute on functions from public;
revoke execute on function public.my_email_verified(), public.set_research_consent(uuid, boolean) from public, anon;
grant execute on function public.my_email_verified(), public.set_research_consent(uuid, boolean) to authenticated;

-- ================================================================ 2. member seats
-- A household has 3 family seats plus exactly one administrator. The administrator either
-- manages only (occupies_seat = false, the 4th identity) or is also one of the 3 family
-- members (occupies_seat = true). Members always occupy a seat. Existing administrators
-- default to "manage only", so every household that was valid under the previous
-- "4 accounts" rule stays valid.
alter table public.household_members add column if not exists occupies_seat boolean not null default false;
update public.household_members set occupies_seat = true where role = 'member' and not occupies_seat;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'household_members_member_has_seat') then
    alter table public.household_members add constraint household_members_member_has_seat check (role = 'admin' or occupies_seat);
  end if;
end $$;

alter table public.households add column if not exists archived_at timestamptz;

-- Seats in use and seats reserved by pending, unexpired invitations. Members of the household
-- only (no counting other households' members by guessing an id).
create or replace function public.household_seat_usage(p_household uuid,
  out seats_used int, out pending_invitations int, out admin_has_seat boolean, out accounts int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_household_member(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  select count(*) filter (where occupies_seat)::int, count(*)::int,
         coalesce(bool_or(occupies_seat) filter (where role = 'admin'), false)
    into seats_used, accounts, admin_has_seat
    from public.household_members where household_id = p_household;
  select count(*)::int into pending_invitations from public.household_invitations
    where household_id = p_household and status = 'pending' and expires_at > now();
end $$;

-- Report (never modify) households that already exceed the new limits.
do $$ declare r record; begin
  for r in select household_id, count(*) filter (where occupies_seat) seats, count(*) accts, count(*) filter (where role = 'admin') admins
             from public.household_members group by household_id
             having count(*) filter (where occupies_seat) > 3 or count(*) > 4 or count(*) filter (where role = 'admin') > 1 loop
    raise notice 'Phase 2 capacity review needed for household % (seats %, accounts %, admins %)', r.household_id, r.seats, r.accts, r.admins;
  end loop;
end $$;

-- Enforced on every write path, under the household row lock (serialises concurrent joins).
-- Inside accept_admin_transfer the two-row swap is checked once at the end instead.
create or replace function public.enforce_member_cap() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare seats int; accts int;
begin
  if new.role = 'member' then new.occupies_seat := true; end if;
  if current_setting('jk.admin_swap', true) = 'on' then return new; end if;
  perform 1 from public.households where id = new.household_id for update;
  if tg_op = 'INSERT' and exists (select 1 from public.households where id = new.household_id and archived_at is not null) then
    perform public.raise_app('HOUSEHOLD_ARCHIVED');
  end if;
  select count(*) filter (where occupies_seat), count(*) into seats, accts
    from public.household_members
    where household_id = new.household_id and not (tg_op = 'UPDATE' and user_id = old.user_id and household_id = old.household_id);
  if new.occupies_seat then seats := seats + 1; end if;
  accts := accts + 1;
  if seats > 3 or accts > 4 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
  return new;
end $$;
drop trigger if exists household_member_cap on public.household_members;
create trigger household_member_cap before insert or update of role, occupies_seat, household_id on public.household_members
  for each row execute function public.enforce_member_cap();

-- The administrator chooses whether they also use one of the 3 family seats.
create or replace function public.set_admin_seat(p_household uuid, p_occupies boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u record;
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  perform 1 from public.households where id = p_household for update;
  if p_occupies then
    select * into u from public.household_seat_usage(p_household);
    if not u.admin_has_seat and u.seats_used + u.pending_invitations >= 3 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
  end if;
  update public.household_members set occupies_seat = p_occupies where household_id = p_household and user_id = auth.uid();
  perform public.audit('household.admin_seat', p_household, 'user', auth.uid()::text, jsonb_build_object('occupies_seat', p_occupies));
end $$;

-- Administrator transfers (used by the lifecycle functions below; see section 5).
create table if not exists public.household_admin_transfers (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  from_user uuid not null references public.profiles(id) on delete cascade,
  to_user uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  check (from_user <> to_user)
);
create unique index if not exists admin_transfer_one_pending on public.household_admin_transfers (household_id) where status = 'pending';
create index if not exists admin_transfer_to_user on public.household_admin_transfers (to_user) where status = 'pending';
alter table public.household_admin_transfers enable row level security;
-- hosted Supabase grants new tables to anon/authenticated by default: start from nothing
revoke all on table public.household_admin_transfers from anon, authenticated;
grant select on public.household_admin_transfers to authenticated;
drop policy if exists admin_transfers_read on public.household_admin_transfers;
create policy admin_transfers_read on public.household_admin_transfers for select to authenticated
  using (from_user = auth.uid() or to_user = auth.uid() or public.is_household_admin(household_id));

-- ================================================================ 3. household lifecycle
-- Creation requires a verified email (also checked by the API) and is idempotent for a
-- retried submission of the same name within 10 minutes.
create or replace function public.create_household(p_name text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare hid uuid; uid uuid := auth.uid(); clean text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if uid is null then perform public.raise_app('NOT_AUTHENTICATED'); end if;
  if not exists (select 1 from auth.users where id = uid and email_confirmed_at is not null) then perform public.raise_app('EMAIL_NOT_VERIFIED'); end if;
  if char_length(clean) not between 2 and 60 then perform public.raise_app('VALIDATION_FAILED'); end if;
  select h.id into hid from public.household_members m join public.households h on h.id = m.household_id
    where m.user_id = uid and m.role = 'admin' and h.name = clean and h.created_at > now() - interval '10 minutes';
  if hid is not null then return hid; end if;   -- duplicate submission
  if exists (select 1 from public.household_members where user_id = uid) then perform public.raise_app('ALREADY_IN_HOUSEHOLD'); end if;
  insert into public.households (name, created_by) values (clean, uid) returning id into hid;
  insert into public.household_members (household_id, user_id, role) values (hid, uid, 'admin');
  perform public.audit('household.create', hid, 'household', hid::text);
  return hid;
end $$;

create or replace function public.rename_household(p_household uuid, p_name text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare clean text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  if char_length(clean) not between 2 and 60 then perform public.raise_app('VALIDATION_FAILED'); end if;
  update public.households set name = clean where id = p_household;
  perform public.audit('household.rename', p_household, 'household', p_household::text);
end $$;

-- Pending admin transfers that involve a person who is leaving or being removed are cancelled.
create or replace function public.cancel_transfers_for(p_household uuid, p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.household_admin_transfers set status = 'cancelled', decided_at = now()
   where household_id = p_household and status = 'pending' and (from_user = p_user or to_user = p_user)
$$;

-- The last person leaving archives the household instead of deleting it: alerts, commands,
-- readings and audit history are kept (retention policy, docs/database/DATA_RETENTION.md).
create or replace function public.leave_household() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.household_members; others int;
begin
  select * into m from public.household_members where user_id = auth.uid();
  if m.user_id is null then perform public.raise_app('NOT_IN_HOUSEHOLD'); end if;
  perform 1 from public.households where id = m.household_id for update;
  perform public.cancel_transfers_for(m.household_id, m.user_id);
  if m.role = 'admin' then
    select count(*) into others from public.household_members where household_id = m.household_id and user_id <> m.user_id;
    if others > 0 then perform public.raise_app('TRANSFER_REQUIRED'); end if;
    update public.devices set household_id = null, state = case when kind = 'virtual' then 'revoked'::public.device_state else 'unpaired'::public.device_state end
      where household_id = m.household_id;
    update public.household_invitations set status = 'revoked', revoked_at = now(), revoked_by = m.user_id
      where household_id = m.household_id and status = 'pending';
    update public.households set archived_at = now() where id = m.household_id;
    delete from public.household_members where household_id = m.household_id and user_id = m.user_id;
    perform public.audit('household.archive', m.household_id, 'household', m.household_id::text);
  else
    delete from public.household_members where household_id = m.household_id and user_id = m.user_id;
    update public.notification_subscriptions set revoked_at = now() where user_id = m.user_id and revoked_at is null;
    perform public.audit('member.leave', m.household_id, 'user', m.user_id::text);
  end if;
end $$;

create or replace function public.remove_member(p_household uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  if p_user = auth.uid() then perform public.raise_app('ADMIN_CANNOT_REMOVE_SELF'); end if;
  perform 1 from public.households where id = p_household for update;
  delete from public.household_members where household_id = p_household and user_id = p_user and role = 'member';
  if not found then perform public.raise_app('MEMBER_NOT_FOUND'); end if;
  perform public.cancel_transfers_for(p_household, p_user);
  update public.notification_subscriptions set revoked_at = now() where user_id = p_user and revoked_at is null;
  perform public.audit('member.remove', p_household, 'user', p_user::text);
end $$;

-- ================================================================ 4. invitations
alter table public.household_invitations add column if not exists revoked_at timestamptz;
alter table public.household_invitations add column if not exists revoked_by uuid references public.profiles(id);
alter table public.household_invitations add column if not exists regenerated_at timestamptz;

-- Pending invitations reserve a family seat until they are accepted, revoked or expire.
create or replace function public.create_invitation(p_household uuid, p_email text, p_token_hash text, p_ttl_hours int default 72)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare inv uuid; em citext := lower(trim(p_email)); u record;
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  if p_ttl_hours not between 1 and 168 then perform public.raise_app('INVALID_TTL'); end if;
  perform 1 from public.households where id = p_household for update;
  if exists (select 1 from public.households where id = p_household and archived_at is not null) then perform public.raise_app('HOUSEHOLD_ARCHIVED'); end if;
  update public.household_invitations set status = 'expired'
    where household_id = p_household and status = 'pending' and expires_at <= now();
  if exists (select 1 from public.household_members m join public.profiles p on p.id = m.user_id
             where m.household_id = p_household and p.email = em) then
    perform public.raise_app('ALREADY_MEMBER');
  end if;
  if exists (select 1 from public.household_invitations where household_id = p_household and email = em and status = 'pending') then
    perform public.raise_app('DUPLICATE_INVITATION');
  end if;
  select * into u from public.household_seat_usage(p_household);
  if u.seats_used + u.pending_invitations >= 3 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
  insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
    values (p_household, em, p_token_hash, auth.uid(), now() + make_interval(hours => p_ttl_hours))
    returning id into inv;
  perform public.audit('invitation.create', p_household, 'invitation', inv::text, jsonb_build_object('email_domain', split_part(em, '@', 2)));
  return inv;
end $$;

-- Issues a new link for a pending or expired invitation. The previous token stops working
-- because its digest is replaced. Re-activating an expired invitation needs a free seat.
create or replace function public.regenerate_invitation(p_invitation uuid, p_token_hash text, p_ttl_hours int default 72) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare inv public.household_invitations; u record;
begin
  select * into inv from public.household_invitations where id = p_invitation;
  if inv.id is null or not public.is_household_admin(inv.household_id) then perform public.raise_app('FORBIDDEN'); end if;
  if p_ttl_hours not between 1 and 168 then perform public.raise_app('INVALID_TTL'); end if;
  perform 1 from public.households where id = inv.household_id for update;
  select * into inv from public.household_invitations where id = p_invitation for update;
  if inv.status not in ('pending', 'expired') then perform public.raise_app('INVITATION_NOT_PENDING'); end if;
  if inv.status = 'expired' or inv.expires_at <= now() then
    select * into u from public.household_seat_usage(inv.household_id);
    if u.seats_used + u.pending_invitations >= 3 then perform public.raise_app('HOUSEHOLD_FULL'); end if;
    if exists (select 1 from public.household_invitations where household_id = inv.household_id and email = inv.email
               and status = 'pending' and id <> inv.id) then perform public.raise_app('DUPLICATE_INVITATION'); end if;
  end if;
  update public.household_invitations
     set token_hash = p_token_hash, status = 'pending', expires_at = now() + make_interval(hours => p_ttl_hours), regenerated_at = now()
   where id = inv.id;
  perform public.audit('invitation.regenerate', inv.household_id, 'invitation', inv.id::text);
end $$;

create or replace function public.revoke_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare hid uuid;
begin
  select household_id into hid from public.household_invitations where id = p_invitation;
  if hid is null or not public.is_household_admin(hid) then perform public.raise_app('FORBIDDEN'); end if;
  update public.household_invitations set status = 'revoked', revoked_at = now(), revoked_by = auth.uid()
    where id = p_invitation and status = 'pending';
  if not found then perform public.raise_app('INVITATION_NOT_PENDING'); end if;
  perform public.audit('invitation.revoke', hid, 'invitation', p_invitation::text);
end $$;

-- Archived households behave as if the invitation does not exist.
create or replace function public.preview_invitation(p_token_hash text)
returns table (household_name text, email citext, status public.invitation_status, expires_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select h.name, i.email, case when i.status = 'pending' and i.expires_at <= now() then 'expired'::public.invitation_status else i.status end, i.expires_at
  from public.household_invitations i join public.households h on h.id = i.household_id
  where i.token_hash = p_token_hash and h.archived_at is null
$$;

create or replace function public.accept_invitation(p_token_hash text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare inv public.household_invitations; uid uuid := auth.uid(); u_email text; u_confirmed timestamptz;
begin
  if uid is null then perform public.raise_app('NOT_AUTHENTICATED'); end if;
  select * into inv from public.household_invitations where token_hash = p_token_hash;
  if inv.id is null then perform public.raise_app('INVITATION_NOT_FOUND'); end if;
  perform 1 from public.households where id = inv.household_id for update;          -- serialise per household
  if exists (select 1 from public.households where id = inv.household_id and archived_at is not null) then
    perform public.raise_app('INVITATION_NOT_FOUND');
  end if;
  select * into inv from public.household_invitations where id = inv.id for update;  -- re-read under the lock
  if inv.token_hash <> p_token_hash then perform public.raise_app('INVITATION_NOT_FOUND'); end if;  -- regenerated meanwhile
  if inv.status <> 'pending' then perform public.raise_app('INVITATION_NOT_PENDING'); end if;
  if inv.expires_at <= now() then
    update public.household_invitations set status = 'expired' where id = inv.id;
    perform public.raise_app('INVITATION_EXPIRED');
  end if;
  select email, email_confirmed_at into u_email, u_confirmed from auth.users where id = uid;
  if u_confirmed is null then perform public.raise_app('EMAIL_NOT_VERIFIED'); end if;
  if lower(u_email) <> lower(inv.email::text) then perform public.raise_app('INVITATION_EMAIL_MISMATCH'); end if;
  if exists (select 1 from public.household_members where user_id = uid) then perform public.raise_app('ALREADY_IN_HOUSEHOLD'); end if;
  -- the member-cap trigger re-checks seats under the same lock
  insert into public.household_members (household_id, user_id, role) values (inv.household_id, uid, 'member');
  update public.household_invitations set status = 'accepted', accepted_by = uid, accepted_at = now() where id = inv.id;
  perform public.audit('invitation.accept', inv.household_id, 'invitation', inv.id::text);
  return inv.household_id;
end $$;

-- ================================================================ 5. administrator transfer
-- Two steps: the administrator proposes (the app requires a recent password re-entry), the
-- chosen member accepts within 48 hours. Exactly one administrator before and after.

create or replace function public.initiate_admin_transfer(p_household uuid, p_to uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare tid uuid;
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  perform 1 from public.households where id = p_household for update;
  update public.household_admin_transfers set status = 'expired', decided_at = now()
    where household_id = p_household and status = 'pending' and expires_at <= now();
  if not exists (select 1 from public.household_members m join auth.users u on u.id = m.user_id
                 where m.household_id = p_household and m.user_id = p_to and m.role = 'member' and u.email_confirmed_at is not null) then
    perform public.raise_app('MEMBER_NOT_FOUND');
  end if;
  if exists (select 1 from public.household_admin_transfers where household_id = p_household and status = 'pending') then
    perform public.raise_app('TRANSFER_PENDING');
  end if;
  insert into public.household_admin_transfers (household_id, from_user, to_user, expires_at)
    values (p_household, auth.uid(), p_to, now() + interval '48 hours') returning id into tid;
  perform public.audit('household.transfer_initiated', p_household, 'user', p_to::text);
  return tid;
end $$;

create or replace function public.cancel_admin_transfer(p_transfer uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.household_admin_transfers;
begin
  select * into t from public.household_admin_transfers where id = p_transfer;
  if t.id is null or not public.is_household_admin(t.household_id) then perform public.raise_app('FORBIDDEN'); end if;
  update public.household_admin_transfers set status = 'cancelled', decided_at = now() where id = p_transfer and status = 'pending';
  if not found then perform public.raise_app('TRANSFER_NOT_PENDING'); end if;
  perform public.audit('household.transfer_cancelled', t.household_id, 'user', t.to_user::text);
end $$;

create or replace function public.respond_admin_transfer(p_transfer uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.household_admin_transfers; from_seat boolean; seats int; accts int;
begin
  select * into t from public.household_admin_transfers where id = p_transfer;
  if t.id is null or t.to_user is distinct from auth.uid() then perform public.raise_app('FORBIDDEN'); end if;
  perform 1 from public.households where id = t.household_id for update;               -- serialise per household
  select * into t from public.household_admin_transfers where id = p_transfer for update;
  if t.status <> 'pending' then perform public.raise_app('TRANSFER_NOT_PENDING'); end if;
  if t.expires_at <= now() then
    update public.household_admin_transfers set status = 'expired', decided_at = now() where id = t.id;
    perform public.raise_app('TRANSFER_EXPIRED');
  end if;
  if not p_accept then
    update public.household_admin_transfers set status = 'declined', decided_at = now() where id = t.id;
    perform public.audit('household.transfer_declined', t.household_id, 'user', t.to_user::text);
    return;
  end if;
  select occupies_seat into from_seat from public.household_members
    where household_id = t.household_id and user_id = t.from_user and role = 'admin';
  if not found then perform public.raise_app('TRANSFER_NOT_PENDING'); end if;  -- proposer is no longer the administrator
  if not exists (select 1 from public.household_members where household_id = t.household_id and user_id = t.to_user and role = 'member') then
    perform public.raise_app('MEMBER_NOT_FOUND');
  end if;
  -- Demote first, then promote (one-admin index). Seat flags swap, so the seat count is
  -- unchanged: the new administrator takes the outgoing administrator's seat choice and the
  -- outgoing administrator becomes a seated member.
  perform set_config('jk.admin_swap', 'on', true);
  update public.household_members set role = 'member', occupies_seat = true where household_id = t.household_id and user_id = t.from_user;
  update public.household_members set role = 'admin', occupies_seat = from_seat where household_id = t.household_id and user_id = t.to_user;
  perform set_config('jk.admin_swap', 'off', true);
  select count(*) filter (where occupies_seat), count(*) into seats, accts from public.household_members where household_id = t.household_id;
  if seats > 3 or accts > 4 or (select count(*) from public.household_members where household_id = t.household_id and role = 'admin') <> 1 then
    perform public.raise_app('HOUSEHOLD_FULL');
  end if;
  update public.household_admin_transfers set status = 'accepted', decided_at = now() where id = t.id;
  perform public.audit('household.transfer_completed', t.household_id, 'user', t.to_user::text, jsonb_build_object('from', t.from_user));
end $$;

-- The one-step transfer from migration 2 is superseded by propose + accept.
revoke execute on function public.transfer_admin(uuid, uuid) from authenticated;

-- ================================================================ 6. append-only audit log
-- Rows can be added (by definer functions and the server) but not edited or deleted. The
-- only allowed update is the foreign key's own ON DELETE SET NULL of household_id; the
-- retention function below may delete old rows.
create or replace function public.audit_logs_append_only() returns trigger
language plpgsql as $$
begin
  if current_setting('jk.audit_retention', true) = 'on' then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' and new.household_id is null and old.household_id is not null
     and (new.id, new.actor_id, new.actor_type, new.action, new.target_type, new.target_id, new.outcome, new.details, new.created_at)
         is not distinct from (old.id, old.actor_id, old.actor_type, old.action, old.target_type, old.target_id, old.outcome, old.details, old.created_at) then
    return new;
  end if;
  raise exception using message = 'AUDIT_IMMUTABLE', errcode = 'P0001';
end $$;
drop trigger if exists audit_logs_append_only on public.audit_logs;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function public.audit_logs_append_only();

create or replace function public.purge_audit_logs(p_days int default 365) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare n bigint;
begin
  if auth.uid() is not null and not public.is_system_admin() then perform public.raise_app('FORBIDDEN'); end if;
  if p_days < 180 then perform public.raise_app('VALIDATION_FAILED'); end if;
  perform set_config('jk.audit_retention', 'on', true);
  delete from public.audit_logs where created_at < now() - make_interval(days => p_days);
  get diagnostics n = row_count;
  perform set_config('jk.audit_retention', 'off', true);
  perform public.audit('retention.audit_purge', null, 'audit_logs', null, jsonb_build_object('deleted', n, 'days', p_days));
  return n;
end $$;

-- ================================================================ 7. cross-table household consistency
-- A command or alert must belong to the household its device belongs to at that moment.
create or replace function public.enforce_device_household() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare dh uuid;
begin
  select household_id into dh from public.devices where id = new.device_id;
  if new.household_id is distinct from dh then perform public.raise_app('HOUSEHOLD_MISMATCH'); end if;
  return new;
end $$;
-- named *_tenant so they run after the *_sim_flag triggers (alphabetical order), keeping that error first
drop trigger if exists device_commands_tenant on public.device_commands;
create trigger device_commands_tenant before insert on public.device_commands
  for each row execute function public.enforce_device_household();
drop trigger if exists alert_events_tenant on public.alert_events;
create trigger alert_events_tenant before insert on public.alert_events
  for each row execute function public.enforce_device_household();

-- ================================================================ 8. grants for new functions
revoke execute on function public.household_seat_usage(uuid), public.set_admin_seat(uuid, boolean), public.rename_household(uuid, text),
  public.cancel_transfers_for(uuid, uuid), public.regenerate_invitation(uuid, text, int), public.initiate_admin_transfer(uuid, uuid),
  public.cancel_admin_transfer(uuid), public.respond_admin_transfer(uuid, boolean), public.purge_audit_logs(int),
  public.enforce_device_household(), public.audit_logs_append_only(), public.enforce_member_cap() from public, anon;
grant execute on function public.set_admin_seat(uuid, boolean), public.rename_household(uuid, text),
  public.regenerate_invitation(uuid, text, int), public.initiate_admin_transfer(uuid, uuid), public.cancel_admin_transfer(uuid),
  public.respond_admin_transfer(uuid, boolean), public.purge_audit_logs(int) to authenticated;
-- household_seat_usage is used by the app as the signed-in user; it only returns counts and
-- callers can already see their own household's members and (admins) invitations.
grant execute on function public.household_seat_usage(uuid) to authenticated;
