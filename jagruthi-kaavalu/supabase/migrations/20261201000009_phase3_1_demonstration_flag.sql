-- Phase 3.1: mark households whose telemetry is synthetic demonstration data.
--
-- The dashboard shows a persistent "Demonstration household: synthetic data" label for these
-- households, so synthetic telemetry (used for screenshots, the printed report and project
-- demonstrations) is never presented as real household monitoring.
--
-- Set only by operators or test fixtures with direct database access: the `authenticated` role
-- has SELECT-only access to public.households (all writes go through functions), so no app user
-- can set or clear it. Existing households keep false; no rows are rewritten.

alter table public.households add column if not exists is_demonstration boolean not null default false;
comment on column public.households.is_demonstration is
  'True when the household''s telemetry is synthetic demonstration data. Labelled in the UI and reports. Not settable through the app.';
