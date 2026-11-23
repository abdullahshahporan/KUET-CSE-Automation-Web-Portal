begin;
-- Students request progression; only the existing administrative endpoint approves it.
grant insert(student_user_id,current_term,requested_term,reason) on public.term_upgrade_requests to authenticated;
create policy upgrade_request on public.term_upgrade_requests for insert to authenticated
with check(student_user_id=auth.uid() and status='pending' and admin_user_id is null and reviewed_at is null
 and exists(select 1 from students s where s.user_id=auth.uid() and s.term=current_term));
commit;
