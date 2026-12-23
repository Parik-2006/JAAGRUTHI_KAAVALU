-- Live hardware dashboard: per-reading firmware diagnostics.
-- Mirrors supabase/tenant/0003_live_hardware_dashboard.sql (database-per-household mode) for the shared
-- database. Additive only: nullable columns without defaults; existing grants and policies cover them.
alter table public.sensor_readings
  add column if not exists blue_led_mode text check (blue_led_mode in ('off', 'on', 'blinking')),
  add column if not exists high_reading_count smallint check (high_reading_count between 0 and 100),
  add column if not exists high_reading_required smallint check (high_reading_required between 1 and 100),
  add column if not exists baseline_ready boolean;
