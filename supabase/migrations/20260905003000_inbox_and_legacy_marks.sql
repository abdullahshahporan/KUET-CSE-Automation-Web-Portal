begin;
-- Keep legacy CSV marks available without allowing one offering to overwrite another.
create table if not exists public.exam_marks (
  id uuid primary key default gen_random_uuid(),
  offering_id uuid not null references public.course_offerings(id),
  course_code text not null,
  student_roll text not null references public.students(roll_no),
  exam_type text not null,
  marks numeric not null check(marks>=0),
  total_marks numeric not null check(total_marks>0 and marks<=total_marks),
  created_at timestamptz not null default now(),
  unique(offering_id,student_roll,exam_type)
);
-- Existing installations may have the former unscoped table. Preserve old rows;
-- they are not exposed until an administrator supplies the correct offering.
alter table public.exam_marks add column if not exists offering_id uuid references public.course_offerings(id);
alter table public.exam_marks drop constraint if exists exam_marks_course_code_student_roll_exam_type_key;
create unique index if not exists exam_marks_offering_roll_type on public.exam_marks(offering_id,student_roll,exam_type);
alter table public.exam_marks enable row level security;
revoke all on public.exam_marks from public,anon,authenticated;
grant all on public.exam_marks to service_role;
grant select on public.exam_marks to authenticated;
create policy marks_read on public.exam_marks for select to authenticated using(
 deptflow_private.teaches(offering_id) or exists(select 1 from students s where s.user_id=auth.uid() and s.roll_no=student_roll and deptflow_private.enrolled(offering_id)));

create or replace function public.notification_unread_count() returns bigint
language sql stable security invoker set search_path=public,pg_temp as $$
 select count(*) from notifications n where not exists(select 1 from notification_reads r where r.notification_id=n.id and r.user_id=auth.uid());
$$;
create or replace function public.mark_all_notifications_read() returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into notification_reads(notification_id,user_id)
 select n.id,auth.uid() from notifications n
 on conflict(notification_id,user_id) do nothing;
$$;
revoke execute on function public.notification_unread_count(),public.mark_all_notifications_read() from public,anon;
grant execute on function public.notification_unread_count(),public.mark_all_notifications_read() to authenticated,service_role;

-- Legacy owner-executed views can bypass table RLS; expose them only after review.
do $$ declare v record; begin
 for v in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m') loop
   execute format('revoke all on public.%I from public,anon,authenticated',v.relname);
 end loop;
end $$;
commit;
