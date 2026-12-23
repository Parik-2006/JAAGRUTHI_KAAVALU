-- auth.users is not readable by `authenticated` (on Supabase or locally). Expose only the one
-- fact the app needs about the caller: whether their own email is verified.
create or replace function public.my_email_verified() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select email_confirmed_at is not null from auth.users where id = auth.uid()), false)
$$;
grant execute on function public.my_email_verified() to authenticated;
