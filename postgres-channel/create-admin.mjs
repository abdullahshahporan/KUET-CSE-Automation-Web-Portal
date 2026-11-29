import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const email = process.argv[2]?.trim().toLowerCase();
const name = process.argv[3]?.trim();
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) ||
    !name || name.length > 120) {
  throw new Error('Usage: node postgres-channel/create-admin.mjs admin@example.org "Full Name"');
}
if (!process.stdin.isTTY || !process.stdin.setRawMode) {
  throw new Error('An interactive terminal is required so the password is not echoed or passed on the command line');
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const finish = (error) => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = chunk => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') return finish(new Error('Cancelled'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else if (character >= ' ' && value.length < 100) value += character;
      }
    };
    process.stdin.on('data', onData);
  });
}

const password = await readHidden('New administrator password: ');
const confirmation = await readHidden('Repeat password: ');
if (password !== confirmation || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
  throw new Error('Passwords must match and contain 12–72 UTF-8 bytes');
}

const hash = await bcrypt.hash(password, 10);
const client = new pg.Client({
  host: process.env.PGHOST || 'db',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'deptflow',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD,
});
await client.connect();
try {
  await client.query('begin');
  const existing = await client.query("select 1 from public.profiles where role in ('ADMIN','HEAD') limit 1");
  if (existing.rowCount) throw new Error('An administrator already exists; use the normal admin workflow');
  const userId = randomUUID();
  await client.query('insert into public.profiles(user_id,email,password_hash,role) values($1,$2,$3,$4)',
    [userId, email, hash, 'ADMIN']);
  await client.query('insert into public.admins(user_id,full_name,permissions) values($1,$2,$3)',
    [userId, name, { all: true }]);
  await client.query('commit');
  console.log(`Created initial administrator ${email}.`);
} catch (error) {
  await client.query('rollback');
  throw error;
} finally {
  await client.end();
}
