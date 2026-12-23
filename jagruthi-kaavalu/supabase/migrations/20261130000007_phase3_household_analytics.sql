-- Phase 3: household analytics support. Forward-only and non-destructive: no table, column or
-- existing policy is changed. Index changes are justified by EXPLAIN ANALYZE results recorded
-- in docs/database/ANALYTICS_QUERY_DESIGN.md.

-- ================================================================ notification readiness
-- notification_subscriptions has no RLS policy (endpoints and keys are server-only). The
-- household administrator may see, per member, only whether a live subscription exists and
-- whether push is enabled in their preferences: never endpoints, keys or user agents.
create or replace function public.household_notification_readiness(p_household uuid)
returns table (user_id uuid, active_subscriptions int, push_enabled boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  return query
    select m.user_id,
           (select count(*)::int from public.notification_subscriptions s where s.user_id = m.user_id and s.revoked_at is null),
           coalesce((select p.notify_push from public.user_preferences p where p.user_id = m.user_id), true)
      from public.household_members m
     where m.household_id = p_household;
end $$;

revoke execute on function public.household_notification_readiness(uuid) from public, anon;
grant execute on function public.household_notification_readiness(uuid) to authenticated;
