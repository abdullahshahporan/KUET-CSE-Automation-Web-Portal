import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(coalesce(
        nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
        nullif(current_setting('request.jwt.claim.sub', true), '')
      ), '')::uuid
    $$;
    grant usage on schema public, auth to anon, authenticated, service_role;`);
  for (const name of readdirSync(join(root, 'supabase/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(root, 'supabase/migrations', name), 'utf8'));
  }
  await db.exec(readFileSync(join(root, 'database/cms_baseline.sql'), 'utf8'));
  await db.exec(readFileSync(join(root, 'database/cms_security_boundary.sql'), 'utf8'));
  const tables = await db.query(`select tablename from pg_tables where schemaname='public'
    and tablename in ('profiles','contact_messages','cms_hero_slides','cms_tv_devices')`);
  assert.equal(tables.rows.length, 4);
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from cms_tv_devices'), /permission denied/);
  await db.query('select * from cms_hero_slides');
  await db.exec('reset role');
  console.log('PostgreSQL and CMS migrations co-install; private TV devices remain private.');
} finally {
  await db.close();
}
