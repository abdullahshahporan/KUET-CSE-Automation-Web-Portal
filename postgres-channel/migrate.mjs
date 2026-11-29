import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checked = spawnSync(process.execPath, [join(root, 'scripts/check-migrations.cjs')], {
  cwd: root, stdio: 'inherit', env: process.env,
});
if (checked.status !== 0) throw new Error('Migration manifest verification failed');

const academic = readdirSync(join(root, 'supabase/migrations'))
  .filter(name => name.endsWith('.sql')).sort()
  .map(name => ({ name, path: join(root, 'supabase/migrations', name) }));
const files = [...academic,
  { name: 'cms_baseline.sql', path: join(root, 'database/cms_baseline.sql') },
  { name: 'cms_security_boundary.sql', path: join(root, 'database/cms_security_boundary.sql') },
];

function withoutOuterTransaction(sql) {
  const start = /^(\s*(?:--[^\r\n]*\r?\n\s*)*)begin;\s*\r?\n/i;
  if (!start.test(sql)) return sql;
  if (!/\s*commit;\s*$/i.test(sql)) throw new Error('Migration has an unmatched outer transaction');
  return sql.replace(start, '$1').replace(/\s*commit;\s*$/i, '');
}

const client = new pg.Client({
  host: process.env.PGHOST || 'db',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'deptflow',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD,
});

await client.connect();
try {
  const existing = await client.query(`select to_regclass('public.postgres_channel_migrations') as history`);
  if (!existing.rows[0].history) {
    const tables = await client.query(`select tablename from pg_tables where schemaname='public' limit 1`);
    if (tables.rowCount) throw new Error('First install requires a fresh, empty database');
    await client.query(`create table public.postgres_channel_migrations (
      name text primary key, sha256 text not null, applied_at timestamptz not null default now()
    )`);
  }

  for (const file of files) {
    const sql = readFileSync(file.path, 'utf8');
    const sha256 = createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
    const prior = await client.query('select sha256 from public.postgres_channel_migrations where name=$1', [file.name]);
    if (prior.rowCount) {
      if (prior.rows[0].sha256 !== sha256) throw new Error(`Already-applied migration changed: ${file.name}`);
      continue;
    }
    await client.query('begin');
    try {
      await client.query(withoutOuterTransaction(sql));
      await client.query('insert into public.postgres_channel_migrations(name,sha256) values($1,$2)', [file.name, sha256]);
      await client.query('commit');
      console.log(`Applied ${file.name}`);
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }
  await client.query("notify pgrst, 'reload schema'");
  console.log(`PostgreSQL channel is ready (${files.length} SQL files).`);
} finally {
  await client.end();
}
