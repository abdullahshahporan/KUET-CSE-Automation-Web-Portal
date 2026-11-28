begin;

-- Legacy marks remain private until a teacher explicitly publishes the offering.
alter table public.exam_marks add column if not exists is_published boolean not null default false;
alter table public.exam_marks add column if not exists published_at timestamptz;
alter table public.exam_marks add column if not exists updated_at timestamptz not null default now();
drop policy if exists marks_read on public.exam_marks;
create policy marks_read on public.exam_marks for select to authenticated using (
  deptflow_private.teaches(offering_id)
  or deptflow_private.is_admin()
  or (is_published and exists (
    select 1 from public.students s
    where s.user_id = auth.uid() and s.roll_no = student_roll
      and deptflow_private.enrolled(offering_id)
  ))
);

create or replace function public.save_exam_marks_batch(p_offering uuid, p_records jsonb)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare item jsonb; course_code_value text; roll_value text; type_value text;
  marks_value numeric; total_value numeric; seen text[] := '{}'; entry_key text;
  saved integer := 0;
begin
  if jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) not between 1 and 500 then
    raise exception 'A batch of 1 to 500 marks is required' using errcode='22023';
  end if;
  select c.code into course_code_value from public.course_offerings o
    join public.courses c on c.id=o.course_id where o.id=p_offering and o.is_active;
  if course_code_value is null then
    raise exception 'Active course offering required' using errcode='22023';
  end if;
  -- A revision hides the whole offering until it is published again.
  update public.exam_marks set is_published=false, published_at=null, updated_at=now()
    where offering_id=p_offering and is_published;
  for item in select value from jsonb_array_elements(p_records) loop
    roll_value := nullif(trim(item->>'student_roll'),'');
    type_value := nullif(trim(item->>'exam_type'),'');
    if roll_value is null or type_value is null or length(type_value)>80
      or jsonb_typeof(item->'marks') <> 'number'
      or jsonb_typeof(item->'total_marks') <> 'number' then
      raise exception 'Invalid marks record' using errcode='22023';
    end if;
    entry_key := roll_value || chr(31) || type_value;
    if entry_key=any(seen) then
      raise exception 'Duplicate student and component in batch' using errcode='22023';
    end if;
    seen := array_append(seen,entry_key);
    marks_value := (item->>'marks')::numeric;
    total_value := (item->>'total_marks')::numeric;
    if marks_value<0 or total_value<=0 or marks_value>total_value or total_value>1000 then
      raise exception 'Marks outside allowed range' using errcode='22023';
    end if;
    if not exists (
      select 1 from public.enrollments e join public.students s on s.user_id=e.student_user_id
      where e.offering_id=p_offering and e.enrollment_status='ENROLLED' and s.roll_no=roll_value
    ) then
      raise exception 'Student is not actively enrolled' using errcode='42501';
    end if;
    insert into public.exam_marks(offering_id,course_code,student_roll,exam_type,marks,total_marks,is_published,published_at,updated_at)
    values(p_offering,course_code_value,roll_value,type_value,marks_value,total_value,false,null,now())
    on conflict(offering_id,student_roll,exam_type) do update set
      course_code=excluded.course_code, marks=excluded.marks, total_marks=excluded.total_marks,
      is_published=false, published_at=null, updated_at=now();
    saved := saved+1;
  end loop;
  return saved;
end $$;
revoke all on function public.save_exam_marks_batch(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_exam_marks_batch(uuid,jsonb) to service_role;

create or replace function public.publish_exam_marks(p_offering uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare affected integer;
begin
  if not exists(select 1 from public.exam_marks where offering_id=p_offering) then
    raise exception 'No marks to publish' using errcode='22023';
  end if;
  update public.exam_marks set is_published=true, published_at=now(), updated_at=now()
    where offering_id=p_offering and not is_published;
  get diagnostics affected=row_count;
  return affected;
end $$;
revoke all on function public.publish_exam_marks(uuid) from public,anon,authenticated;
grant execute on function public.publish_exam_marks(uuid) to service_role;

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  sender_name text not null check(length(sender_name) between 1 and 120),
  sender_email text not null check(length(sender_email) between 3 and 254),
  subject text not null check(length(subject) between 1 and 200),
  message text not null check(length(message) between 1 and 5000),
  created_at timestamptz not null default now()
);
alter table public.contact_messages enable row level security;
revoke all on public.contact_messages from public,anon,authenticated;
grant all on public.contact_messages to service_role;

-- A separate claim table avoids modifying/deleting historical duplicate notifications.
create table if not exists public.notification_event_keys (
  event_key text primary key,
  notification_id uuid references public.notifications(id) on delete cascade
);
alter table public.notification_event_keys enable row level security;
revoke all on public.notification_event_keys from public,anon,authenticated;
grant all on public.notification_event_keys to service_role;
insert into public.notification_event_keys(event_key,notification_id)
select distinct on (type,metadata->>'event_key') type || ':' || (metadata->>'event_key'),id
from public.notifications where metadata->>'event_key' is not null
order by type,metadata->>'event_key',created_at,id
on conflict(event_key) do nothing;

create or replace function public.create_notification_once(p_payload jsonb,p_event_key text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare claimed text; found_id uuid; new_id uuid;
begin
  if p_event_key is null or length(p_event_key) not between 1 and 300 then
    raise exception 'Valid event key required' using errcode='22023';
  end if;
  insert into public.notification_event_keys(event_key) values(p_event_key)
    on conflict(event_key) do nothing returning event_key into claimed;
  if claimed is null then
    select notification_id into found_id from public.notification_event_keys where event_key=p_event_key;
    return jsonb_build_object('id',found_id,'created',false);
  end if;
  insert into public.notifications(type,title,body,target_type,target_value,target_year_term,created_by,created_by_role,metadata,expires_at)
  values(p_payload->>'type',p_payload->>'title',p_payload->>'body',p_payload->>'target_type',
    p_payload->>'target_value',p_payload->>'target_year_term',(p_payload->>'created_by')::uuid,
    p_payload->>'created_by_role',coalesce(p_payload->'metadata','{}'::jsonb),
    (p_payload->>'expires_at')::timestamptz)
  returning id into new_id;
  update public.notification_event_keys set notification_id=new_id where event_key=p_event_key;
  return jsonb_build_object('id',new_id,'created',true);
end $$;
revoke all on function public.create_notification_once(jsonb,text) from public,anon,authenticated;
grant execute on function public.create_notification_once(jsonb,text) to service_role;

-- Persist a completed solver job and all its drafts as one database statement.
create or replace function public.persist_generated_routine(p_job jsonb,p_drafts jsonb,p_metrics jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare job_row public.routine_generation_jobs%rowtype; draft_row jsonb; slot_row jsonb;
  draft_id_value uuid;
begin
  if jsonb_typeof(p_drafts) <> 'array' then
    raise exception 'Draft array required' using errcode='22023';
  end if;
  if jsonb_array_length(p_drafts) not between 1 and 5 then
    raise exception 'One to five drafts required' using errcode='22023';
  end if;
  insert into public.routine_generation_jobs(session,year,term,section,status,requested_by,solver_input,constraints)
  values(p_job->>'session',(p_job->>'year')::integer,(p_job->>'term')::integer,
    p_job->>'section','running',(p_job->>'requested_by')::uuid,
    p_job->'solver_input',p_job->'constraints') returning * into job_row;
  for draft_row in select value from jsonb_array_elements(p_drafts) loop
    if jsonb_typeof(draft_row->'slots') <> 'array' then
      raise exception 'Draft slots array required' using errcode='22023';
    end if;
    insert into public.routine_drafts(job_id,draft_name,score,total_penalty,penalty_components,
      hard_conflict_count,soft_warning_count,summary)
    values(job_row.id,draft_row->>'draft_name',(draft_row->>'score')::numeric,
      (draft_row->>'total_penalty')::numeric,draft_row->'penalty_components',
      (draft_row->>'hard_conflict_count')::integer,(draft_row->>'soft_warning_count')::integer,
      draft_row->'summary') returning id into draft_id_value;
    for slot_row in select value from jsonb_array_elements(draft_row->'slots') loop
      insert into public.routine_draft_slots(draft_id,activity_id,course_offering_id,course_id,
        teacher_user_id,room_number,day_of_week,start_period,end_period,start_time,end_time,
        year,term,section,group_name,course_type,is_lab,is_combined,is_locked,conflict_status,conflict_reasons)
      values(draft_id_value,slot_row->>'activity_id',(slot_row->>'course_offering_id')::uuid,
        (slot_row->>'course_id')::uuid,(slot_row->>'teacher_user_id')::uuid,
        slot_row->>'room_number',(slot_row->>'day_of_week')::integer,
        (slot_row->>'start_period')::integer,(slot_row->>'end_period')::integer,
        (slot_row->>'start_time')::time,(slot_row->>'end_time')::time,
        (slot_row->>'year')::integer,(slot_row->>'term')::integer,
        slot_row->>'section',slot_row->>'group_name',slot_row->>'course_type',
        coalesce((slot_row->>'is_lab')::boolean,false),coalesce((slot_row->>'is_combined')::boolean,false),
        false,coalesce(slot_row->>'conflict_status','valid'),coalesce(slot_row->'conflict_reasons','[]'::jsonb));
    end loop;
  end loop;
  update public.routine_generation_jobs set status='completed',
    best_score=(p_drafts->0->>'score')::numeric,completed_at=now(),solver_metrics=p_metrics
    where id=job_row.id returning * into job_row;
  return to_jsonb(job_row);
end $$;
revoke all on function public.persist_generated_routine(jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.persist_generated_routine(jsonb,jsonb,jsonb) to service_role;

commit;
