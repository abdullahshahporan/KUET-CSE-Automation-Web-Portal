begin;

-- Keep the privileged routine functions compatible with deployments whose
-- profiles.role column is an enum rather than text.
alter table public.profiles drop constraint if exists supported_profile_role;
alter table public.profiles add constraint supported_profile_role
  check (upper(role::text) in ('ADMIN','HEAD','TEACHER','STUDENT','STAFF'));

grant usage on schema deptflow_private to service_role;
revoke all on function public.get_routine_revision() from public,anon,authenticated;
grant execute on function public.get_routine_revision() to service_role;
revoke all on function public.commit_routine_draft(bigint,uuid,integer,uuid,jsonb,jsonb,boolean,boolean)
  from public,anon,authenticated;
grant execute on function public.commit_routine_draft(bigint,uuid,integer,uuid,jsonb,jsonb,boolean,boolean)
  to service_role;

commit;
