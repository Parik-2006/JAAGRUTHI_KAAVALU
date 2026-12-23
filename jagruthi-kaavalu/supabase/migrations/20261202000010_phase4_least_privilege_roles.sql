-- Phase 4: least-privilege database roles. Forward-only; no data is read, rewritten or deleted.
--
-- Before Phase 4, asService() ran with the application's own connection role, which is the
-- PostgreSQL superuser in local development (it bypasses RLS and owns every object).
-- This migration introduces two NOLOGIN group roles that hold explicit, per-table grants:
--
--   jk_service      the trusted server paths that have no end-user identity: device
--                   authentication and ingestion, notification fan-out, local-auth bookkeeping,
--                   rate limiting and server-written audit rows. NOT a superuser, NO BYPASSRLS:
--                   every table it touches has an explicit policy "to jk_service".
--   jk_maintenance  the hourly-rollup worker, backfill and retention (grants in migration 0011).
--
-- Login roles (with passwords) are NOT created here: scripts/db-roles.ts provisions them with an
-- administrator connection (docs/security/LEAST_PRIVILEGE_DATABASE_ROLES.md). Roles are
-- cluster-global, so creation is idempotent ("if not exists") and attributes are re-asserted.

-- ================================================================ 1. group roles
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'jk_service') then
    create role jk_service nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'jk_maintenance') then
    create role jk_maintenance nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication;
  end if;
end $$;
-- re-assert the attributes in case a role with the same name already existed with more power
alter role jk_service nologin nosuperuser nocreatedb nocreaterole nobypassrls noreplication;
alter role jk_maintenance nologin nosuperuser nocreatedb nocreaterole nobypassrls noreplication;

-- ================================================================ 2. jk_service grants
grant usage on schema public to jk_service;

grant select on public.profiles, public.user_preferences, public.households, public.household_members to jk_service;
grant select, insert, update on public.devices, public.device_credentials, public.device_pairing_tokens, public.device_status to jk_service;
grant select, insert on public.sensor_readings to jk_service;
grant select, insert, update on public.test_sessions to jk_service;
grant select, insert on public.experiment_labels, public.calibration_history to jk_service;
grant insert on public.research_exports to jk_service;
grant select, insert, update on public.alert_events, public.device_commands, public.notification_subscriptions to jk_service;
grant select, insert on public.alert_acknowledgements, public.command_acknowledgements, public.notification_logs to jk_service;
grant select, insert, update, delete on public.simulation_sessions to jk_service;
grant select, insert, delete on public.simulation_readings, public.simulation_events to jk_service;
grant select, insert, update, delete on public.rate_limits to jk_service;
-- the audit log is append-only for the runtime: insert, never select/update/delete
grant insert on public.audit_logs to jk_service;
grant usage on all sequences in schema public to jk_service;
-- the command state-machine trigger is SECURITY INVOKER and raises through raise_app()
grant execute on function public.raise_app(text) to jk_service;

-- Row policies. The service role has no user identity, so its row access is declared per table
-- (who may call these paths is decided by the authenticated server code: device bearer secret,
-- session cookie, CRON secret). Commands it is not granted remain impossible.
do $$ declare t text; begin
  foreach t in array array['profiles', 'user_preferences', 'households', 'household_members', 'devices', 'device_credentials',
    'device_pairing_tokens', 'device_status', 'sensor_readings', 'test_sessions', 'experiment_labels', 'calibration_history',
    'research_exports', 'alert_events', 'device_commands', 'notification_subscriptions', 'alert_acknowledgements',
    'command_acknowledgements', 'notification_logs', 'simulation_sessions', 'simulation_readings', 'simulation_events', 'rate_limits'] loop
    execute format('drop policy if exists %I on public.%I', t || '_jk_service', t);
    execute format('create policy %I on public.%I for all to jk_service using (true) with check (true)', t || '_jk_service', t);
  end loop;
end $$;
drop policy if exists audit_logs_jk_service_insert on public.audit_logs;
create policy audit_logs_jk_service_insert on public.audit_logs for insert to jk_service with check (true);

-- Local authentication store (plain PostgreSQL only: on Supabase, Supabase Auth owns identities
-- and these objects do not exist).
do $$ begin
  if to_regnamespace('local_auth') is not null then
    grant usage on schema local_auth to jk_service;
    grant select, insert, update, delete on local_auth.sessions to jk_service;
    grant select, insert, update on local_auth.credentials, local_auth.email_tokens to jk_service;
    grant select, insert on local_auth.mail_outbox to jk_service;
    grant usage on all sequences in schema local_auth to jk_service;
    if to_regclass('auth.users') is not null then
      grant usage on schema auth to jk_service;
      grant select, insert on auth.users to jk_service;
      grant update (email_confirmed_at) on auth.users to jk_service;
    end if;
  end if;
end $$;

-- ================================================================ 3. SECURITY DEFINER hardening
-- Migration 0002's definer functions set search_path = public without pg_temp. When pg_temp is
-- not listed, PostgreSQL searches it FIRST for tables, so a caller's temporary table could
-- shadow an unqualified name. Every definer function in public now pins pg_temp last.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.prosecdef loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;

-- Re-assert function hygiene: nothing in public is executable by PUBLIC or anon.
revoke execute on all functions in schema public from public, anon;
alter default privileges in schema public revoke execute on functions from public;
-- Re-grant what migrations 0002-0009 granted to authenticated (the blanket revoke above only
-- touched PUBLIC and anon, so these grants are unchanged; listed for reviewability).
revoke all on all tables in schema public from anon;

comment on role jk_service is 'Jaagruthi Kaavalu: restricted runtime service role (no BYPASSRLS, explicit grants). Assumed per transaction by asService().';
comment on role jk_maintenance is 'Jaagruthi Kaavalu: restricted maintenance role (rollups, backfill, retention). Assumed per transaction by the maintenance CLI.';
