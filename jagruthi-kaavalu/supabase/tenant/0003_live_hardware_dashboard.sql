-- Jaagruthi Kaavalu — HOUSEHOLD (TENANT) DATABASE, version 3 (live hardware dashboard).
--
-- Applied per household database by `npm run tenancy -- migrate --all`. 0001 and 0002 are frozen.
-- Additive only: nullable columns without defaults (no table rewrite, existing rows keep NULL, which
-- the dashboard shows as "not reported"). Table-level grants and RLS policies already cover new columns.
--
--   blue_led_mode          what the firmware is driving on the blue LED: off, on or blinking
--   high_reading_count     consecutive readings at or above a threshold (firmware alarm rule)
--   high_reading_required  how many consecutive high readings raise the firmware alarm
--   baseline_ready         firmware reports a valid clean-air baseline and thresholds
alter table public.sensor_readings
  add column if not exists blue_led_mode text check (blue_led_mode in ('off', 'on', 'blinking')),
  add column if not exists high_reading_count smallint check (high_reading_count between 0 and 100),
  add column if not exists high_reading_required smallint check (high_reading_required between 1 and 100),
  add column if not exists baseline_ready boolean;
