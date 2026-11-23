begin;

-- Draft activities need a stable identity so every row belonging to a combined
-- class moves together. Existing drafts intentionally remain null and must be
-- regenerated before they can be edited or published.
alter table public.routine_draft_slots
  add column if not exists activity_id text;
create index if not exists idx_routine_draft_slots_activity
  on public.routine_draft_slots(draft_id, activity_id);

-- Preserve exact-time combined classes while rejecting duplicate or partially
-- overlapping manual routine rows.
create or replace function public.check_routine_slot_conflict()
returns trigger language plpgsql security definer
set search_path=public,pg_temp as $$
begin
  if new.start_time>=new.end_time then
    raise exception 'Invalid routine interval' using errcode='22023';
  end if;
  if exists(
    select 1 from public.routine_slots current
    join public.course_offerings existing on existing.id=current.offering_id
    join public.course_offerings proposed on proposed.id=new.offering_id
    where current.day_of_week=new.day_of_week
      and current.start_time<new.end_time and new.start_time<current.end_time
      and (tg_op='INSERT' or current.id<>new.id)
      and (
        current.offering_id=new.offering_id
        or (
          (current.room_number=new.room_number or existing.teacher_user_id=proposed.teacher_user_id)
          and not (
            current.start_time=new.start_time and current.end_time=new.end_time
            and current.offering_id<>new.offering_id
            and current.section is distinct from new.section
          )
        )
      )
  ) then
    raise exception 'Routine slot overlaps an existing assignment' using errcode='23P01';
  end if;
  return new;
end $$;
drop trigger if exists routine_slot_conflict_guard on public.routine_slots;
create trigger routine_slot_conflict_guard before insert or update on public.routine_slots
for each row execute function public.check_routine_slot_conflict();
revoke all on function public.check_routine_slot_conflict() from public,anon,authenticated;

alter table public.profiles drop constraint if exists supported_profile_role;
alter table public.profiles add constraint supported_profile_role
  check (upper(role::text) in ('ADMIN','HEAD','TEACHER','STUDENT','STAFF'));

create schema if not exists deptflow_private;
create table if not exists deptflow_private.routine_revision_state (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0
);
insert into deptflow_private.routine_revision_state(singleton, revision)
values(true, 0) on conflict(singleton) do nothing;
revoke all on deptflow_private.routine_revision_state from public, anon, authenticated, service_role;

create or replace function deptflow_private.bump_routine_revision()
returns trigger language plpgsql security definer
set search_path=public,deptflow_private,pg_temp as $$
begin
  update deptflow_private.routine_revision_state
     set revision=revision+1 where singleton;
  return null;
end $$;
revoke all on function deptflow_private.bump_routine_revision() from public,anon,authenticated;

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'profiles','teachers','rooms','courses','course_offerings','enrollments',
    'routine_slots','routine_generation_jobs','routine_drafts','routine_draft_slots',
    'teacher_availability','course_schedule_requirements','routine_constraints'
  ] loop
    execute format('drop trigger if exists routine_revision_changed on public.%I',table_name);
    execute format(
      'create trigger routine_revision_changed after insert or update or delete on public.%I '
      'for each statement execute function deptflow_private.bump_routine_revision()',table_name);
  end loop;
end $$;

create or replace function public.get_routine_revision()
returns bigint language sql stable security definer
set search_path=public,deptflow_private,pg_temp as $$
  select revision from deptflow_private.routine_revision_state where singleton
$$;
revoke all on function public.get_routine_revision() from public,anon,authenticated;
grant execute on function public.get_routine_revision() to service_role;

create or replace function public.commit_routine_draft(
  p_revision bigint,
  p_actor uuid,
  p_session_version integer,
  p_draft uuid,
  p_rows jsonb,
  p_metrics jsonb,
  p_publish boolean default false,
  p_replace boolean default true
) returns jsonb
language plpgsql security definer
set search_path=public,deptflow_private,pg_temp as $$
declare
  actor_role text;
  actor_active boolean;
  actor_session integer;
  job_id_value uuid;
  job_session text;
  job_year integer;
  job_term integer;
  job_section text;
  saved_input jsonb;
  input_row_count integer;
  distinct_count integer;
  slot_count integer;
  updated_count integer;
  current_revision bigint;
  version_id uuid;
begin
  select upper(role::text),is_active,session_version
    into actor_role,actor_active,actor_session
    from public.profiles where user_id=p_actor for update;
  if actor_role is null or not actor_active or actor_role not in ('ADMIN','HEAD')
     or actor_session is distinct from p_session_version then
    raise exception 'Current administrator session is not authorized'
      using errcode='42501';
  end if;

  if jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows)=0
     or jsonb_typeof(p_metrics) is distinct from 'object' then
    raise exception 'Complete draft state required' using errcode='22023';
  end if;

  select count(*),count(distinct id) into input_row_count,distinct_count
    from jsonb_to_recordset(p_rows) as r(id uuid);
  select count(*) into slot_count from public.routine_draft_slots
    where draft_id=p_draft;
  if input_row_count<>distinct_count or input_row_count<>slot_count or slot_count=0 then
    raise exception 'Complete draft state required' using errcode='22023';
  end if;
  if exists(
    select 1 from jsonb_to_recordset(p_rows) as r(id uuid,activity_id text)
    left join public.routine_draft_slots s
      on s.id=r.id and s.draft_id=p_draft and s.activity_id=r.activity_id
    where s.id is null or r.activity_id is null
  ) then
    raise exception 'Draft rows do not match the selected draft activities'
      using errcode='22023';
  end if;

  select d.job_id,j.session,j.year,j.term,j.section,j.solver_input
    into job_id_value,job_session,job_year,job_term,job_section,saved_input
    from public.routine_drafts d
    join public.routine_generation_jobs j on j.id=d.job_id
    where d.id=p_draft
    for update of d,j;
  if job_id_value is null or saved_input is null then
    raise exception 'Complete draft state required' using errcode='22023';
  end if;

  -- Every participant locks resources in this order. This prevents a partial
  -- edit and makes publications sharing a teacher or room serialize safely.
  perform s.id from public.routine_draft_slots s
    where s.draft_id=p_draft order by s.id for update;
  perform o.id from public.course_offerings o
    where o.id in (select s.course_offering_id from public.routine_draft_slots s where s.draft_id=p_draft)
    order by o.id for update;
  perform t.user_id from public.teachers t
    where t.user_id in (select s.teacher_user_id from public.routine_draft_slots s where s.draft_id=p_draft)
    order by t.user_id for update;
  perform p.user_id from public.profiles p
    where p.user_id in (select s.teacher_user_id from public.routine_draft_slots s where s.draft_id=p_draft)
    order by p.user_id for share;
  perform r.room_number from public.rooms r
    where r.room_number in (
      select x.room_number from jsonb_to_recordset(p_rows) as x(room_number text)
    ) order by r.room_number for update;
  perform a.id from public.teacher_availability a
    where a.teacher_user_id in (select s.teacher_user_id from public.routine_draft_slots s where s.draft_id=p_draft)
    order by a.id for share;
  perform q.id from public.course_schedule_requirements q
    where q.session=job_session and q.year=job_year and q.term=job_term
      and (q.section is null or q.section=job_section)
    order by q.id for share;
  perform e.id from public.enrollments e
    where e.offering_id in (select s.course_offering_id from public.routine_draft_slots s where s.draft_id=p_draft)
    order by e.id for share;
  perform rs.id from public.routine_slots rs
    join public.course_offerings o on o.id=rs.offering_id
    where o.teacher_user_id in (select s.teacher_user_id from public.routine_draft_slots s where s.draft_id=p_draft)
       or rs.room_number in (select x.room_number from jsonb_to_recordset(p_rows) as x(room_number text))
    order by rs.id for update of rs;

  select revision into current_revision
    from deptflow_private.routine_revision_state where singleton for update;
  if current_revision is distinct from p_revision then
    raise exception 'Scheduling data changed; rebuild validation state'
      using errcode='40001';
  end if;

  update public.routine_draft_slots s set
    day_of_week=r.day_of_week,
    start_period=r.start_period,
    end_period=r.end_period,
    room_number=r.room_number,
    start_time=r.start_time,
    end_time=r.end_time,
    conflict_status=r.conflict_status,
    conflict_reasons=coalesce(r.conflict_reasons,'[]'::jsonb)
  from jsonb_to_recordset(p_rows) as r(
    id uuid,activity_id text,day_of_week integer,start_period integer,end_period integer,
    room_number text,start_time time,end_time time,conflict_status text,conflict_reasons jsonb
  ) where s.id=r.id and s.draft_id=p_draft and s.activity_id=r.activity_id;
  get diagnostics updated_count = row_count;
  if updated_count<>slot_count then
    raise exception 'Complete draft state required' using errcode='22023';
  end if;

  update public.routine_drafts set
    score=greatest(0,100-coalesce((p_metrics->>'total_penalty')::numeric,0)),
    total_penalty=coalesce((p_metrics->>'total_penalty')::numeric,0),
    penalty_components=coalesce(p_metrics->'penalty_components','{}'::jsonb),
    hard_conflict_count=coalesce((p_metrics->>'hard_conflict_count')::integer,0),
    soft_warning_count=coalesce((p_metrics->>'soft_warning_count')::integer,0),
    summary=coalesce(p_metrics->'summary','{}'::jsonb),
    is_selected=false
  where id=p_draft;

  if p_publish then
    if coalesce((p_metrics->>'hard_conflict_count')::integer,-1)<>0
       or exists(select 1 from public.routine_draft_slots where draft_id=p_draft and conflict_status='conflict') then
      raise exception 'Cannot publish a draft with hard conflicts' using errcode='22023';
    end if;
    if exists(
      select 1 from public.routine_draft_slots s
      join public.course_offerings o on o.id=s.course_offering_id
      join public.teachers t on t.user_id=s.teacher_user_id
      join public.profiles p on p.user_id=t.user_id
      left join public.rooms r on r.room_number=s.room_number
      where s.draft_id=p_draft and (
        not o.is_active or not p.is_active or t.is_on_leave or r.room_number is null or not r.is_active
        or o.teacher_user_id<>s.teacher_user_id or o.course_id<>s.course_id
        or s.start_time is null or s.end_time is null or s.start_time>=s.end_time
        or (s.day_of_week=6 and coalesce((saved_input#>>'{options,allowSaturday}')::boolean,false)=false)
      )
    ) then
      raise exception 'Cannot publish: assignments, rooms, teachers or calendar changed'
        using errcode='22023';
    end if;
    if exists(
      select 1 from public.routine_draft_slots s
      join public.teacher_availability a on a.teacher_user_id=s.teacher_user_id
      where s.draft_id=p_draft and a.day_of_week=s.day_of_week
        and a.availability_type='unavailable'
        and s.start_period<=a.end_period and a.start_period<=s.end_period
    ) then
      raise exception 'Cannot publish: a teacher is unavailable' using errcode='22023';
    end if;
    if exists(
      select 1 from public.routine_draft_slots a
      join public.routine_draft_slots b on a.draft_id=b.draft_id and a.id<b.id
      where a.draft_id=p_draft and a.activity_id<>b.activity_id
        and a.day_of_week=b.day_of_week
        and a.start_time<b.end_time and b.start_time<a.end_time
        and (a.teacher_user_id=b.teacher_user_id or a.room_number=b.room_number
             or (a.section is not distinct from b.section and a.group_name is not distinct from b.group_name))
    ) then
      raise exception 'Cannot publish: the draft contains an overlapping teacher, room or cohort'
        using errcode='22023';
    end if;
    if exists(
      select 1 from public.routine_draft_slots d
      join public.course_offerings proposed on proposed.id=d.course_offering_id
      join public.routine_slots rs on rs.day_of_week=d.day_of_week
        and rs.start_time<d.end_time and d.start_time<rs.end_time
      join public.course_offerings existing on existing.id=rs.offering_id
      where d.draft_id=p_draft
        and (not p_replace or rs.offering_id not in (
          select course_offering_id from public.routine_draft_slots where draft_id=p_draft
        ))
        and (rs.room_number=d.room_number or existing.teacher_user_id=d.teacher_user_id
             or (existing.session=job_session and existing.term=(job_year::text||'-'||job_term::text)
                 and coalesce(rs.section,existing.section)=coalesce(d.section,proposed.section)))
    ) then
      raise exception 'Cannot publish: current timetable resources now conflict'
        using errcode='22023';
    end if;

    if p_replace then
      delete from public.routine_slots
      where offering_id in (
        select course_offering_id from public.routine_draft_slots where draft_id=p_draft
      );
    end if;
    insert into public.routine_slots(
      offering_id,room_number,day_of_week,start_time,end_time,section
    ) select course_offering_id,room_number,day_of_week,start_time,end_time,section
      from public.routine_draft_slots where draft_id=p_draft order by id;

    update public.routine_drafts set is_selected=false
      where job_id=job_id_value and id<>p_draft;
    update public.routine_drafts set is_selected=true where id=p_draft;
    insert into public.routine_versions(
      session,year,term,section,source_draft_id,published_by,change_summary
    ) values(
      job_session,job_year,job_term,job_section,p_draft,p_actor,
      jsonb_build_object('slots',p_rows,'metrics',p_metrics)
    ) returning id into version_id;

    insert into public.notifications(
      type,title,body,target_type,target_value,created_by,created_by_role,metadata
    ) select 'ROUTINE_PUBLISHED','Class routine updated',
        'The published class routine has been updated.','COURSE',c.code,
        p_actor,actor_role,jsonb_build_object('draft_id',p_draft,'version_id',version_id,'slot_id',s.id)
      from public.routine_draft_slots s join public.courses c on c.id=s.course_id
      where s.draft_id=p_draft order by s.id;
  end if;

  select revision into current_revision
    from deptflow_private.routine_revision_state where singleton;
  return jsonb_build_object(
    'draftId',p_draft,'published',p_publish,'versionId',version_id,
    'revision',current_revision,'slotCount',slot_count
  );
end $$;

revoke all on function public.commit_routine_draft(bigint,uuid,integer,uuid,jsonb,jsonb,boolean,boolean)
  from public,anon,authenticated;
grant execute on function public.commit_routine_draft(bigint,uuid,integer,uuid,jsonb,jsonb,boolean,boolean)
  to service_role;
grant usage on schema deptflow_private to service_role;

commit;
