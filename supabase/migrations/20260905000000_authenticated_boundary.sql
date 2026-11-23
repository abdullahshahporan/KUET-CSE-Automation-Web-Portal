begin;

alter table public.profiles add column if not exists session_version integer not null default 0;
create or replace function public.invalidate_profile_sessions() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.password_hash is distinct from old.password_hash or new.role is distinct from old.role
     or new.is_active is distinct from old.is_active then
    new.session_version := old.session_version + 1;
  end if;
  return new;
end $$;
drop trigger if exists invalidate_profile_sessions on public.profiles;
create trigger invalidate_profile_sessions before update on public.profiles
for each row execute function public.invalidate_profile_sessions();

create table if not exists public.password_recovery_tokens (
  token_hash text primary key,
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  expires_at timestamptz not null
);
create or replace function public.consume_password_recovery(p_email text, p_token_hash text, p_password_hash text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare actor uuid;
begin
  select t.user_id into actor from password_recovery_tokens t join profiles p on p.user_id=t.user_id
    where t.token_hash=p_token_hash and t.expires_at>clock_timestamp() and p.email=p_email and p.is_active
    for update of t;
  if actor is null then return false; end if;
  delete from password_recovery_tokens where user_id=actor;
  update profiles set password_hash=p_password_hash where user_id=actor;
  return true;
end $$;
create or replace function public.revoke_user_sessions(p_user_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update profiles set session_version=session_version+1 where user_id=p_user_id;
$$;

-- Replace legacy grants/policies completely. A name such as "service role"
-- does not restrict the role. Unknown tables remain denied until classified.
do $$ declare t record; p record; begin
  for p in select schemaname,tablename,policyname from pg_policies where schemaname='public' loop
    execute format('drop policy %I on %I.%I',p.policyname,p.schemaname,p.tablename);
  end loop;
  for t in select tablename from pg_tables where schemaname='public' loop
    execute format('alter table public.%I enable row level security',t.tablename);
    execute format('revoke all on public.%I from public, anon, authenticated',t.tablename);
    for p in select column_name from information_schema.columns where table_schema='public' and table_name=t.tablename loop
      execute format('revoke all (%I) on public.%I from public,anon,authenticated',p.column_name,t.tablename);
    end loop;
    execute format('grant all on public.%I to service_role',t.tablename);
  end loop;
end $$;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public;

create schema if not exists deptflow_private;
revoke all on schema deptflow_private from public;
grant usage on schema deptflow_private to authenticated;
create or replace function deptflow_private.is_admin() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from profiles p left join admins a on a.user_id=p.user_id where p.user_id=auth.uid() and p.is_active and (p.role='HEAD' or (p.role='ADMIN' and (a.permissions is null or a.permissions->>'all'='true'))));
$$;
create or replace function deptflow_private.teaches(off uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from course_offerings where id=off and teacher_user_id=auth.uid() and is_active);
$$;
create or replace function deptflow_private.enrolled(off uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from enrollments where offering_id=off and student_user_id=auth.uid() and enrollment_status='ENROLLED');
$$;
create or replace function deptflow_private.sees_student(student uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select student=auth.uid() or deptflow_private.is_admin() or exists(
   select 1 from enrollments e join course_offerings o on o.id=e.offering_id
   where e.student_user_id=student and e.enrollment_status='ENROLLED' and o.teacher_user_id=auth.uid() and o.is_active);
$$;
create or replace function deptflow_private.sees_notification(n public.notifications) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select (n.expires_at is null or n.expires_at>now()) and exists(select 1 from profiles p
 left join students s on s.user_id=p.user_id where p.user_id=auth.uid() and p.is_active and (
 n.target_type='ALL' or (n.target_type='USER' and n.target_value=p.user_id::text)
 or (n.target_type='ROLE' and n.target_value=p.role::text)
 or (n.target_type='YEAR_TERM' and n.target_value=s.term)
 or (n.target_type='SECTION' and n.target_value=s.section and n.target_year_term=s.term)
 or (n.target_type='COURSE' and exists(select 1 from course_offerings o join courses c on c.id=o.course_id
   where c.code=n.target_value and (deptflow_private.enrolled(o.id) or deptflow_private.teaches(o.id))))));
$$;
revoke execute on all functions in schema deptflow_private from public;
grant execute on all functions in schema deptflow_private to authenticated,service_role;

grant select(user_id,email,role,is_active,last_login,created_at,updated_at) on public.profiles to authenticated;
create policy profile_read on public.profiles for select to authenticated
using (deptflow_private.sees_student(user_id) or exists(select 1 from public.teachers t where t.user_id=profiles.user_id));
grant select on public.students to authenticated;
grant update(full_name,phone) on public.students to authenticated;
create policy student_read on public.students for select to authenticated using(deptflow_private.sees_student(user_id));
create policy student_update on public.students for update to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
grant select on public.teachers to authenticated;
grant update(full_name,phone,office_room) on public.teachers to authenticated;
create policy teacher_read on public.teachers for select to authenticated using(true);
create policy teacher_update on public.teachers for update to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());

-- Academic catalog is readable after authentication, writable only through admin APIs.
do $$ declare name text; begin
 foreach name in array array['courses','curriculum','course_offerings','rooms','routine_slots','admin_direct_bookings'] loop
   if to_regclass('public.'||name) is not null then
     execute format('grant select on public.%I to authenticated',name);
     execute format('create policy catalog_read on public.%I for select to authenticated using(true)',name);
   end if;
 end loop;
end $$;
grant select on public.enrollments,public.optional_course_assignments to authenticated;
create policy enrolment_read on public.enrollments for select to authenticated
using(student_user_id=auth.uid() or deptflow_private.teaches(offering_id) or deptflow_private.is_admin());
create policy optional_read on public.optional_course_assignments for select to authenticated
using(student_user_id=auth.uid() or deptflow_private.teaches(offering_id) or deptflow_private.is_admin());

grant select,insert,update,delete on public.class_sessions,public.geo_attendance_rooms to authenticated;
create policy session_read on public.class_sessions for select to authenticated
using(deptflow_private.enrolled(offering_id) or deptflow_private.teaches(offering_id) or deptflow_private.is_admin());
create policy session_write on public.class_sessions for all to authenticated
using(deptflow_private.teaches(offering_id)) with check(deptflow_private.teaches(offering_id));
create policy geo_room_read on public.geo_attendance_rooms for select to authenticated
using(deptflow_private.enrolled(offering_id) or deptflow_private.teaches(offering_id) or deptflow_private.is_admin());
create policy geo_room_write on public.geo_attendance_rooms for all to authenticated
using(teacher_user_id=auth.uid() and deptflow_private.teaches(offering_id))
with check(teacher_user_id=auth.uid() and deptflow_private.teaches(offering_id)
  and exists(select 1 from class_sessions s where s.id=session_id and s.offering_id=geo_attendance_rooms.offering_id));
grant select,insert,delete on public.geo_attendance_codes to authenticated;
create policy code_owner on public.geo_attendance_codes for all to authenticated
using(exists(select 1 from geo_attendance_rooms r where r.id=room_id and r.teacher_user_id=auth.uid()))
with check(exists(select 1 from geo_attendance_rooms r where r.id=room_id and r.teacher_user_id=auth.uid() and r.is_active and r.end_time>now()));
grant select on public.geo_attendance_logs to authenticated;
create policy geo_log_read on public.geo_attendance_logs for select to authenticated
using(student_user_id=auth.uid() or deptflow_private.is_admin() or exists(select 1 from geo_attendance_rooms r where r.id=geo_room_id and r.teacher_user_id=auth.uid()));

grant select,insert,update on public.attendance_records to authenticated;
create policy attendance_read on public.attendance_records for select to authenticated
using(exists(select 1 from enrollments e where e.id=enrollment_id and (e.student_user_id=auth.uid() or deptflow_private.teaches(e.offering_id))) or deptflow_private.is_admin());
create policy attendance_write on public.attendance_records for all to authenticated
using(exists(select 1 from enrollments e where e.id=enrollment_id and deptflow_private.teaches(e.offering_id)))
with check(marked_by_teacher_user_id=auth.uid() and exists(select 1 from enrollments e join class_sessions s on s.offering_id=e.offering_id
  where e.id=enrollment_id and s.id=session_id and e.enrollment_status='ENROLLED' and deptflow_private.teaches(e.offering_id)));
grant select on public.attendance to authenticated;
create policy flat_attendance_read on public.attendance for select to authenticated using(
 exists(select 1 from students s where s.roll_no=student_roll and deptflow_private.sees_student(s.user_id)));

grant select,insert,update,delete on public.exams to authenticated;
create policy exam_read on public.exams for select to authenticated using(deptflow_private.enrolled(offering_id) or deptflow_private.teaches(offering_id) or deptflow_private.is_admin());
create policy exam_teacher on public.exams for all to authenticated using(deptflow_private.teaches(offering_id)) with check(deptflow_private.teaches(offering_id));
grant select,insert,update on public.exam_scores to authenticated;
create policy score_read on public.exam_scores for select to authenticated using(
 exists(select 1 from enrollments e where e.id=enrollment_id and ((e.student_user_id=auth.uid() and published_at is not null) or deptflow_private.teaches(e.offering_id))) or deptflow_private.is_admin());
create policy score_teacher on public.exam_scores for all to authenticated using(
 exists(select 1 from exams x where x.id=exam_id and deptflow_private.teaches(x.offering_id))) with check(
 exists(select 1 from exams x join enrollments e on e.offering_id=x.offering_id where x.id=exam_id and e.id=enrollment_id
 and deptflow_private.teaches(x.offering_id) and obtained_marks<=x.max_marks));

grant select on public.notifications to authenticated;
create policy inbox_read on public.notifications for select to authenticated using(deptflow_private.sees_notification(notifications));
grant select,insert,update,delete on public.notification_reads,public.device_push_tokens to authenticated;
create policy reads_owner on public.notification_reads for all to authenticated using(user_id=auth.uid())
with check(user_id=auth.uid() and exists(select 1 from notifications n where n.id=notification_id));
create policy tokens_owner on public.device_push_tokens for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
grant select on public.room_booking_requests,public.cr_room_requests,public.term_upgrade_requests to authenticated;
create policy booking_read on public.room_booking_requests for select to authenticated using(teacher_user_id=auth.uid() or status='approved' or deptflow_private.is_admin());
create policy cr_read on public.cr_room_requests for select to authenticated using(student_user_id=auth.uid() or teacher_user_id=auth.uid() or deptflow_private.is_admin());
create policy upgrade_read on public.term_upgrade_requests for select to authenticated using(student_user_id=auth.uid() or deptflow_private.is_admin());

-- Only deliberately public content retains anonymous SELECT. No anonymous writes.
do $$ declare t record; predicate text; begin
 for t in select tablename from pg_tables where schemaname='public' and (tablename like 'cms_%' or tablename='notices')
 and tablename not in ('cms_tv_devices') loop
   predicate := case when exists(select 1 from information_schema.columns where table_schema='public' and table_name=t.tablename and column_name='is_active') then 'is_active=true' else 'true' end;
   execute format('grant select on public.%I to anon,authenticated',t.tablename);
   execute format('create policy public_content on public.%I for select to anon,authenticated using(%s)',t.tablename,predicate);
   execute format('grant insert,update,delete on public.%I to authenticated',t.tablename);
   execute format('create policy cms_admin on public.%I for all to authenticated using(deptflow_private.is_admin()) with check(deptflow_private.is_admin())',t.tablename);
 end loop;
end $$;
commit;
