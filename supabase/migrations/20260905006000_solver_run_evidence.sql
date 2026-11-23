begin;
alter table public.routine_generation_jobs add column if not exists solver_input jsonb;
alter table public.routine_generation_jobs add column if not exists solver_metrics jsonb;
alter table public.routine_drafts add column if not exists total_penalty numeric;
alter table public.routine_drafts add column if not exists penalty_components jsonb;
commit;
