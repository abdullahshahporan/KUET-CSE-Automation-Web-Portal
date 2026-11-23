begin;
create or replace function public.record_teacher_attendance(p_teacher uuid,p_offering uuid,p_starts timestamptz,p_room text,p_entries jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare sid uuid; entry record; enrollment uuid; course_code_value text; student_roll_value text;
begin
 perform 1 from course_offerings where id=p_offering and teacher_user_id=p_teacher and is_active for update;
 if not found then raise exception 'Offering is not assigned to this teacher' using errcode='42501'; end if;
 if p_starts is null or jsonb_typeof(p_entries)<>'object' or p_entries='{}'::jsonb then raise exception 'Attendance entries and start time are required'; end if;
 select c.code into course_code_value from courses c join course_offerings o on o.course_id=c.id where o.id=p_offering;
 for entry in select * from jsonb_each_text(p_entries) loop
  if entry.value not in ('PRESENT','ABSENT','LATE','EXCUSED') or not exists(select 1 from enrollments e where e.offering_id=p_offering and e.student_user_id=entry.key::uuid and e.enrollment_status='ENROLLED') then
   raise exception 'Attendance requires a valid status and active enrolment';
  end if;
 end loop;
 select id into sid from class_sessions where offering_id=p_offering and starts_at=p_starts limit 1;
 if sid is null then
  insert into class_sessions(offering_id,starts_at,ends_at,room_number) values(p_offering,p_starts,p_starts+interval '1 hour',nullif(p_room,'')) returning id into sid;
 end if;
 for entry in select * from jsonb_each_text(p_entries) loop
  select e.id,s.roll_no into enrollment,student_roll_value from enrollments e join students s on s.user_id=e.student_user_id where e.offering_id=p_offering and e.student_user_id=entry.key::uuid and e.enrollment_status='ENROLLED';
  insert into attendance_records(session_id,enrollment_id,status,marked_by_teacher_user_id)
    values(sid,enrollment,entry.value,p_teacher)
    on conflict(session_id,enrollment_id) do update set status=excluded.status,marked_by_teacher_user_id=excluded.marked_by_teacher_user_id;
  delete from attendance where course_code=course_code_value and student_roll=student_roll_value and date=(p_starts at time zone 'Asia/Dhaka')::date;
  insert into attendance(course_code,student_roll,date,status) values(course_code_value,student_roll_value,(p_starts at time zone 'Asia/Dhaka')::date,case when entry.value='ABSENT' then 'absent' else 'present' end);
 end loop;
 return sid;
end $$;
revoke all on function public.record_teacher_attendance(uuid,uuid,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_teacher_attendance(uuid,uuid,timestamptz,text,jsonb) to service_role;

-- Notification persistence always creates its delivery record in the same transaction.
create or replace function public.enqueue_notification_delivery() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into notification_push_outbox(notification_id,status) values(new.id,'pending') on conflict(notification_id) do nothing;
 return new;
end $$;
revoke all on function public.enqueue_notification_delivery() from public,anon,authenticated;
create trigger notification_delivery_outbox after insert on public.notifications for each row execute function public.enqueue_notification_delivery();
commit;
