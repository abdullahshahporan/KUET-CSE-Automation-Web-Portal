const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const {sqlFile,databaseTestOptions}=require('./database-files.cjs');
test('database migrations enforce grants, row ownership, session revocation and atomic attendance', databaseTestOptions, async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to anon,authenticated,service_role;`);
    for (const file of fs.readdirSync(sqlFile('supabase/migrations')).filter(f => f.endsWith('.sql')).sort()) {
      await db.exec(fs.readFileSync(sqlFile(`supabase/migrations/${file}`), 'utf8'));
    }
    const protectedTables = ['profiles','students','notifications','device_push_tokens','geo_attendance_logs','password_recovery_tokens'];
    const rls = await db.query(`select c.relname, c.relrowsecurity from pg_class c
      join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname = any($1::text[])`, [protectedTables]);
    assert.equal(rls.rows.length, protectedTables.length);
    for (const row of rls.rows) assert.equal(row.relrowsecurity, true, `${row.relname} must enable RLS`);
    const a='00000000-0000-4000-8000-000000000001', b='00000000-0000-4000-8000-000000000002';
    await db.exec(`insert into profiles(user_id,email,password_hash,role) values ('${a}','a@example.invalid','hash','STUDENT'),('${b}','b@example.invalid','hash','STUDENT');
      insert into notifications(id,type,title,body,target_type,target_value) values
      ('10000000-0000-4000-8000-000000000001','announcement','Private A','Private','USER','${a}'),
      ('10000000-0000-4000-8000-000000000002','announcement','Private B','Private','USER','${b}');`);
    await db.exec('set role anon');
    for (const table of ['profiles','students','notifications','device_push_tokens','geo_attendance_logs','password_recovery_tokens']) {
      await assert.rejects(db.query(`select * from ${table}`), /permission denied/);
    }
    await assert.rejects(db.query(`select consume_password_recovery('x','y','z')`), /permission denied/);
    await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','${a}',false);`);
    const inbox = await db.query('select title from notifications');
    assert.deepEqual(inbox.rows.map(r=>r.title), ['Private A']);
    await assert.rejects(db.query('select password_hash from profiles'), /permission denied/);
    await assert.rejects(db.query(`update profiles set password_hash='changed'`), /permission denied/);
    await assert.rejects(db.query(`insert into device_push_tokens(user_id,platform,token) values('${b}','android','stolen')`), /row-level security/);
    await db.exec(`insert into device_push_tokens(user_id,platform,token) values('${a}','android','own');`);
    assert.equal((await db.query('select * from device_push_tokens')).rows.length,1);
    await db.exec(`reset role; update profiles set password_hash='replacement' where user_id='${a}'`);
    assert.equal((await db.query(`select session_version from profiles where user_id='${a}'`)).rows[0].session_version,1);
    // An invalid attendance submission cannot manufacture enrolment or write any copy.
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','20000000-0000-4000-8000-000000000001',22.9,89.5,null)`), /not open/);
    assert.equal((await db.query('select count(*)::int as n from enrollments')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int as n from geo_attendance_logs')).rows[0].n,0);
    const teacher='00000000-0000-4000-8000-000000000003', course='30000000-0000-4000-8000-000000000001';
    const offering='40000000-0000-4000-8000-000000000001', session='50000000-0000-4000-8000-000000000001';
    const room='20000000-0000-4000-8000-000000000001';
    await db.exec(`insert into profiles(user_id,email,password_hash,role) values('${teacher}','teacher@example.invalid','hash','TEACHER');
      insert into teachers(user_id,full_name,phone) values('${teacher}','Demo Teacher','');
      insert into students(user_id,roll_no,full_name,phone,term,session) values('${a}','DEMO1','Demo Student','','1-1','DEMO');
      insert into courses(id,code,title,credit) values('${course}','DEMO101','Demo',3);
      insert into course_offerings(id,course_id,teacher_user_id,term,session) values('${offering}','${course}','${teacher}','1-1','DEMO');
      insert into rooms(room_number,is_active,latitude,longitude) values('DEMO',true,22.9,89.5);
      insert into class_sessions(id,offering_id,room_number,starts_at,ends_at) values('${session}','${offering}','DEMO',now()-interval '1 minute',now()+interval '1 hour');
      insert into geo_attendance_rooms(id,offering_id,session_id,teacher_user_id,room_number,start_time,end_time)
        values('${room}','${offering}','${session}','${teacher}','DEMO',now()-interval '1 minute',now()+interval '1 hour');
      insert into geo_attendance_codes(room_id,code) values('${room}','123456');`);
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','${room}',22.9,89.5,'123456')`), /enrolment/);
    await db.exec(`insert into enrollments(offering_id,student_user_id) values('${offering}','${a}')`);
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','${room}',22.9,89.5,'wrong')`), /verification code/);
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','${room}',0,0,'123456')`), /radius/);
    // Force failure in the last write and prove preceding writes roll back too.
    await db.exec(`alter table attendance add constraint test_reject_write check(false) not valid`);
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','${room}',22.9,89.5,'123456')`), /test_reject_write/);
    assert.equal((await db.query('select count(*)::int as n from geo_attendance_logs')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int as n from attendance_records')).rows[0].n,0);
    await db.exec('alter table attendance drop constraint test_reject_write');
    await db.query(`select submit_geo_attendance('${a}','${room}',22.9,89.5,'123456')`);
    await assert.rejects(db.query(`select submit_geo_attendance('${a}','${room}',22.9,89.5,'123456')`), /duplicate key/);
    for (const table of ['geo_attendance_logs','attendance_records','attendance']) assert.equal((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n,1);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${a}',false)`);
    assert.equal((await db.query('select * from geo_attendance_codes')).rows.length,0);
    await assert.rejects(db.query(`select submit_geo_attendance('${b}','${room}',22.9,89.5,'123456')`), /permission denied/);
    // Mark-all is database-scoped and covers more than the first API page.
    await db.exec(`reset role; insert into notifications(type,title,body,target_type,target_value)
      select 'announcement','Bulk','Fixture','USER','${a}' from generate_series(1,510);
      set role authenticated; select set_config('request.jwt.claim.sub','${a}',false)`);
    assert.equal(Number((await db.query('select notification_unread_count() as n')).rows[0].n),511);
    await db.query('select mark_all_notifications_read()');
    assert.equal(Number((await db.query('select notification_unread_count() as n')).rows[0].n),0);
    await db.exec('reset role');
    assert.equal((await db.query(`select count(*)::int as n from notification_reads where user_id='${b}'`)).rows[0].n,0);
    // Competing approvals cannot occupy the same room/time; adjacent intervals can.
    await db.exec(`insert into admin_direct_bookings(room_number,booking_date,day_of_week,start_time,end_time,booked_by_user_id)
      values('DEMO','2026-09-06',0,'09:00','10:00','${teacher}')`);
    await assert.rejects(db.query(`insert into admin_direct_bookings(room_number,booking_date,day_of_week,start_time,end_time,booked_by_user_id)
      values('DEMO','2026-09-06',0,'09:30','10:30','${teacher}')`),/already booked/);
    await db.exec(`insert into admin_direct_bookings(room_number,booking_date,day_of_week,start_time,end_time,booked_by_user_id)
      values('DEMO','2026-09-06',0,'10:00','11:00','${teacher}')`);
    await assert.rejects(db.query(`select record_teacher_attendance('${b}','${offering}','2026-09-07T03:00:00Z','DEMO','{"${a}":"PRESENT"}')`), /not assigned/);
    const before = Number((await db.query('select count(*) as n from class_sessions')).rows[0].n);
    await assert.rejects(db.query(`select record_teacher_attendance('${teacher}','${offering}','2026-09-07T03:00:00Z','DEMO','{"${a}":"PRESENT","${b}":"ABSENT"}')`), /active enrolment/);
    assert.equal(Number((await db.query('select count(*) as n from class_sessions')).rows[0].n),before);
    await db.query(`select record_teacher_attendance('${teacher}','${offering}','2026-09-07T03:00:00Z','DEMO','{"${a}":"PRESENT"}')`);
    await db.query(`select record_teacher_attendance('${teacher}','${offering}','2026-09-07T03:00:00Z','DEMO','{"${a}":"ABSENT"}')`);
    assert.equal(Number((await db.query('select count(*) as n from class_sessions')).rows[0].n),before+1);
    assert.equal(Number((await db.query('select count(*) as n from notifications n where not exists(select 1 from notification_push_outbox o where o.notification_id=n.id)')).rows[0].n),0);
    // Draft marks remain private until publication, and a rejected batch rolls back.
    const validMarks = [{student_roll:'DEMO1',exam_type:'CT-1',marks:18,total_marks:20}];
    await db.query('select save_exam_marks_batch($1::uuid,$2::jsonb)',[offering,JSON.stringify(validMarks)]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${a}',false)`);
    assert.equal((await db.query('select * from exam_marks')).rows.length,0);
    await db.exec('reset role');
    await assert.rejects(db.query('select save_exam_marks_batch($1::uuid,$2::jsonb)',[offering,JSON.stringify([
      {student_roll:'DEMO1',exam_type:'CT-1',marks:19,total_marks:20},
      {student_roll:'BAD',exam_type:'CT-2',marks:10,total_marks:20},
    ])]),/not actively enrolled/);
    assert.equal(Number((await db.query("select marks from exam_marks where student_roll='DEMO1'")).rows[0].marks),18);
    await db.query('select publish_exam_marks($1::uuid)',[offering]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${a}',false)`);
    assert.equal((await db.query('select * from exam_marks')).rows.length,1);
    await db.exec('reset role');
    await db.query('select save_exam_marks_batch($1::uuid,$2::jsonb)',[offering,JSON.stringify(validMarks)]);
    assert.equal((await db.query('select is_published from exam_marks')).rows[0].is_published,false);

    // The event key is claimed atomically; repeated calls return the first row.
    const notification = {type:'announcement',title:'Once',body:'Body',target_type:'USER',target_value:a,
      created_by:null,created_by_role:'SYSTEM',metadata:{event_key:'fixture'},expires_at:null};
    const first = (await db.query('select create_notification_once($1::jsonb,$2::text) as result',[
      JSON.stringify(notification),'announcement:fixture'])).rows[0].result;
    const second = (await db.query('select create_notification_once($1::jsonb,$2::text) as result',[
      JSON.stringify(notification),'announcement:fixture'])).rows[0].result;
    assert.equal(first.created,true);
    assert.equal(second.created,false);
    assert.equal(second.id,first.id);

    // Solver persistence commits either the whole job and slots or nothing.
    const jobInput = {session:'DEMO',year:1,term:1,section:'A',requested_by:teacher,solver_input:{},constraints:{}};
    const slot = {activity_id:'fixture',course_offering_id:offering,course_id:course,teacher_user_id:teacher,
      room_number:'DEMO',day_of_week:0,start_period:1,end_period:1,start_time:'08:00:00',end_time:'08:50:00',
      year:1,term:1,section:'A',group_name:null,course_type:'Theory',is_lab:false,is_combined:false,
      conflict_status:'valid',conflict_reasons:[]};
    const payload = [{draft_name:'Draft',score:90,total_penalty:10,penalty_components:{},
      hard_conflict_count:0,soft_warning_count:0,summary:{},slots:[slot]}];
    const beforeJobs = Number((await db.query('select count(*) as n from routine_generation_jobs')).rows[0].n);
    await assert.rejects(db.query('select persist_generated_routine($1::jsonb,$2::jsonb,$3::jsonb)',[
      JSON.stringify(jobInput),JSON.stringify([{...payload[0],slots:[slot,{...slot,room_number:'MISSING'}]}]),'{}',
    ]),/foreign key/);
    assert.equal(Number((await db.query('select count(*) as n from routine_generation_jobs')).rows[0].n),beforeJobs);
    const persisted = (await db.query('select persist_generated_routine($1::jsonb,$2::jsonb,$3::jsonb) as job',[
      JSON.stringify(jobInput),JSON.stringify(payload),'{}',
    ])).rows[0].job;
    assert.equal(persisted.status,'completed');
    assert.equal((await db.query('select count(*)::int as n from routine_draft_slots where activity_id=\'fixture\'')).rows[0].n,1);
  } finally { await db.close(); }
});
