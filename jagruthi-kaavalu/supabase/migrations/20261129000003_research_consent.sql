-- Household admins opt in (or out) of anonymised research use of their device telemetry.
create or replace function public.set_research_consent(p_household uuid, p_consent boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_household_admin(p_household) then perform public.raise_app('FORBIDDEN'); end if;
  update public.households set research_consent = p_consent where id = p_household;
  perform public.audit('household.research_consent', p_household, 'household', p_household::text, jsonb_build_object('consent', p_consent));
end $$;
grant execute on function public.set_research_consent(uuid, boolean) to authenticated;
