begin;
-- Pending requests are submitted through authenticated server APIs. Approval is
-- serialized on the physical room, including competing request types.
create or replace function public.check_approved_booking() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare booking_day date; old_id uuid;
begin
 if new.status<>'approved' then return new; end if;
 booking_day := case when tg_table_name='cr_room_requests' then (to_jsonb(new)->>'request_date')::date else (to_jsonb(new)->>'booking_date')::date end;
 if booking_day is null or new.start_time>=new.end_time then raise exception 'Invalid booking interval' using errcode='22023'; end if;
 perform 1 from rooms where room_number=new.room_number and is_active for update;
 if not found then raise exception 'Room unavailable' using errcode='22023'; end if;
 if exists(select 1 from routine_slots s where s.room_number=new.room_number and s.day_of_week=extract(dow from booking_day)
   and (s.valid_from is null or s.valid_from<=booking_day) and (s.valid_until is null or s.valid_until>=booking_day)
   and s.start_time<new.end_time and s.end_time>new.start_time)
 or exists(select 1 from cr_room_requests b where b.room_number=new.room_number and b.status='approved'
   and b.request_date=booking_day and b.start_time<new.end_time and b.end_time>new.start_time
   and (tg_table_name<>'cr_room_requests' or b.id<>new.id))
 or exists(select 1 from room_booking_requests b where b.room_number=new.room_number and b.status='approved'
   and b.booking_date=booking_day and b.start_time<new.end_time and b.end_time>new.start_time
   and (tg_table_name<>'room_booking_requests' or b.id<>new.id))
 or exists(select 1 from admin_direct_bookings b where b.room_number=new.room_number and b.status='approved'
   and b.booking_date=booking_day and b.start_time<new.end_time and b.end_time>new.start_time
   and (tg_table_name<>'admin_direct_bookings' or b.id<>new.id)) then
   raise exception 'Room is already booked' using errcode='23P01';
 end if;
 return new;
end $$;
do $$ declare name text; begin
 foreach name in array array['cr_room_requests','room_booking_requests','admin_direct_bookings'] loop
 execute format('create trigger booking_conflict_guard before insert or update on public.%I for each row execute function public.check_approved_booking()',name);
 end loop;
end $$;
revoke all on function public.check_approved_booking() from public,anon,authenticated;

-- CRs can manage only exams they created in their enrolled cohort.
create or replace function deptflow_private.cr_for(off uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from students s join course_offerings o on o.term=s.term and o.section=s.section
 where s.user_id=auth.uid() and s.is_cr and o.id=off and deptflow_private.enrolled(off));
$$;
revoke all on function deptflow_private.cr_for(uuid) from public;
grant execute on function deptflow_private.cr_for(uuid) to authenticated,service_role;
create policy exam_cr on public.exams for all to authenticated
using(created_by_student_user_id=auth.uid() and deptflow_private.cr_for(offering_id))
with check(created_by_student_user_id=auth.uid() and deptflow_private.cr_for(offering_id));

grant insert,update on public.attendance to authenticated;
create policy flat_attendance_teacher on public.attendance for all to authenticated
using(exists(select 1 from courses c join course_offerings o on o.course_id=c.id
 join enrollments e on e.offering_id=o.id join students s on s.user_id=e.student_user_id
 where c.code=course_code and s.roll_no=student_roll and e.enrollment_status='ENROLLED' and deptflow_private.teaches(o.id)))
with check(exists(select 1 from courses c join course_offerings o on o.course_id=c.id
 join enrollments e on e.offering_id=o.id join students s on s.user_id=e.student_user_id
 where c.code=course_code and s.roll_no=student_roll and e.enrollment_status='ENROLLED' and deptflow_private.teaches(o.id)));
grant update(status) on public.geo_attendance_logs to authenticated;
create policy geo_log_teacher_update on public.geo_attendance_logs for update to authenticated
using(exists(select 1 from geo_attendance_rooms r where r.id=geo_room_id and r.teacher_user_id=auth.uid()))
with check(exists(select 1 from geo_attendance_rooms r where r.id=geo_room_id and r.teacher_user_id=auth.uid()));

-- Published, untargeted notices are public; private audiences are not.
drop policy if exists public_content on public.notices;
create policy public_notice on public.notices for select to anon,authenticated
using(is_published and (expires_at is null or expires_at>now()) and target_term is null and target_session is null and target_batch is null);
create policy cohort_notice on public.notices for select to authenticated
using(is_published and (expires_at is null or expires_at>now()) and exists(select 1 from students s where s.user_id=auth.uid()
 and (target_term is null or target_term=s.term) and (target_session is null or target_session=s.session) and (target_batch is null or target_batch=s.batch)));
commit;
