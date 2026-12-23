-- Simulations are driven by an open browser tab. Track the last tick so abandoned runs can
-- be stopped instead of leaving a simulated alert active indefinitely.
alter table public.simulation_sessions add column if not exists last_tick_at timestamptz not null default now();
