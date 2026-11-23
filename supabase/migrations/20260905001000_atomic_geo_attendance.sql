begin;
create unique index if not exists geo_attendance_once on public.geo_attendance_logs(geo_room_id,student_user_id);
create unique index if not exists attendance_record_once on public.attendance_records(session_id,enrollment_id);
create or replace function public.submit_geo_attendance(p_student uuid,p_room uuid,p_lat double precision,p_lon double precision,p_code text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r geo_attendance_rooms%rowtype; location rooms%rowtype; e enrollments%rowtype;
 distance double precision; required_code text; actor_roll text; actor_section text;
 actor_group text; roll_tail integer; course_code_value text;
begin
 if p_lat is null or p_lon is null or not (p_lat between -90 and 90) or not (p_lon between -180 and 180) then
   raise exception 'Invalid coordinates' using errcode='22023';
 end if;
 select * into r from geo_attendance_rooms where id=p_room for update;
 if not found or not r.is_active or clock_timestamp()<r.start_time or clock_timestamp()>=r.end_time then
   raise exception 'Attendance session is not open' using errcode='22023';
 end if;
 select * into e from enrollments where offering_id=r.offering_id and student_user_id=p_student and enrollment_status='ENROLLED' for share;
 if not found then raise exception 'Active enrolment required' using errcode='42501'; end if;
 if r.session_id is null or not exists(select 1 from class_sessions where id=r.session_id and offering_id=r.offering_id) then
   raise exception 'Class session does not match the attendance offering' using errcode='22023';
 end if;
 select roll_no,section into actor_roll,actor_section from students where user_id=p_student;
 if r.section ~ '^[AB][12]$' then
   roll_tail := substring(actor_roll from '([0-9]{1,3})$')::integer;
   actor_group := case
     when roll_tail between 1 and 30 then 'A1'
     when roll_tail between 31 and 60 then 'A2'
     when roll_tail between 61 and 90 then 'B1'
     when roll_tail between 91 and 120 then 'B2'
   end;
   if actor_group is null or upper(r.section)<>actor_group then
     raise exception 'Student lab group does not match this attendance room' using errcode='42501';
   end if;
 elsif r.section is not null and actor_section is distinct from r.section then
   raise exception 'Student section does not match this attendance room' using errcode='42501';
 end if;
 select code into required_code from geo_attendance_codes where room_id=r.id;
 if required_code is not null and required_code is distinct from trim(p_code) then
   raise exception 'Incorrect verification code' using errcode='42501';
 end if;
 select * into location from rooms where room_number=r.room_number and is_active;
 if not found or location.latitude is null or location.longitude is null
    or not (location.latitude between -90 and 90) or not (location.longitude between -180 and 180) then
   raise exception 'Valid room coordinates required' using errcode='22023';
 end if;
 distance := 6371000 * 2 * asin(sqrt(least(1,greatest(0,power(sin(radians(p_lat-location.latitude)/2),2)
   +cos(radians(p_lat))*cos(radians(location.latitude))*power(sin(radians(p_lon-location.longitude)/2),2)))));
 if distance>r.range_meters then raise exception 'Outside attendance radius' using errcode='42501'; end if;
 insert into geo_attendance_logs(geo_room_id,student_user_id,latitude,longitude,distance_meters,status)
 values(r.id,p_student,p_lat,p_lon,round(distance),'PRESENT');
 insert into attendance_records(session_id,enrollment_id,status,marked_by_teacher_user_id,remarks)
 values(r.session_id,e.id,'PRESENT',r.teacher_user_id,'Geo-attendance')
 on conflict(session_id,enrollment_id) do update set status='PRESENT',remarks='Geo-attendance';
 select c.code into course_code_value from course_offerings o join courses c on c.id=o.course_id where o.id=r.offering_id;
 delete from attendance where student_roll=actor_roll and course_code=course_code_value and date=r.date;
 insert into attendance(course_code,student_roll,date,status,section_or_group)
 values(course_code_value,actor_roll,r.date,'present',r.section);
 return jsonb_build_object('success',true,'distance',round(distance),'message','Attendance recorded successfully');
end $$;
revoke all on function public.submit_geo_attendance(uuid,uuid,double precision,double precision,text) from public,anon,authenticated;
grant execute on function public.submit_geo_attendance(uuid,uuid,double precision,double precision,text) to service_role;
commit;
