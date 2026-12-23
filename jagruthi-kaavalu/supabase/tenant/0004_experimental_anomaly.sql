-- Jaagruthi Kaavalu — HOUSEHOLD (TENANT) DATABASE, version 4 (provisional experimental anomaly detection).
--
-- Applied per household database by `npm run tenancy -- migrate --all`. 0001-0003 are frozen.
-- Additive only: nullable columns without defaults (no table rewrite; existing rows keep NULL = "not
-- reported by this firmware"). Table-level grants and RLS policies already cover new columns.
--
--   exp_enabled        experimental detection switched on in the firmware (E key)
--   exp_ready          valid initialization: warm-up elapsed and both gas sensors connected
--   exp_alarm          the experimental anomaly is driving the red LED and buzzer
--   exp_high_count     consecutive valid samples above an experimental trigger level
--   exp_high_required  how many consecutive samples raise the anomaly
--   exp_temp_support   temperature at or above the support level (evidence only, never a trigger)
--   exp_config         thresholds in force: {mq6, mq2, mq6_clear, mq2_clear, temp_c, warmup_s}
alter table public.sensor_readings
  add column if not exists exp_enabled boolean,
  add column if not exists exp_ready boolean,
  add column if not exists exp_alarm boolean,
  add column if not exists exp_high_count smallint check (exp_high_count between 0 and 100),
  add column if not exists exp_high_required smallint check (exp_high_required between 1 and 100),
  add column if not exists exp_temp_support boolean,
  add column if not exists exp_config jsonb;
