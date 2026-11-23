-- Apply to the separate CMS project, if one is used, after its existing schema.
-- Public content keeps SELECT; mutations use /api/cms-data with a server-only key.
begin;
do $$ declare t record;p record; predicate text; begin
 for t in select tablename from pg_tables where schemaname='public' and tablename like 'cms_%' loop
   for p in select policyname from pg_policies where schemaname='public' and tablename=t.tablename loop
     execute format('drop policy %I on public.%I',p.policyname,t.tablename);
   end loop;
   execute format('revoke all on public.%I from public,anon,authenticated',t.tablename);
   execute format('alter table public.%I enable row level security',t.tablename);
   execute format('grant all on public.%I to service_role',t.tablename);
   if t.tablename='cms_tv_devices' then continue; end if;
   predicate := case
     when t.tablename='cms_news_events' then 'published_at is not null and published_at<=now()'
     when exists(select 1 from information_schema.columns where table_schema='public' and table_name=t.tablename and column_name='is_active') then 'is_active=true'
     else 'true'
   end;
   execute format('grant select on public.%I to anon,authenticated',t.tablename);
   execute format('create policy published_content on public.%I for select to anon,authenticated using(%s)',t.tablename,predicate);
 end loop;
end $$;
commit;
