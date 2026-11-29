import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const envPath = join(directory, '.env');
const privateDirectory = join(directory, 'private');
const bootstrapPath = join(privateDirectory, 'bootstrap.sql');
const mobileConfigPath = join(privateDirectory, 'mobile-supabase-config.dart');
const tvEnvPath = join(privateDirectory, 'tv.env');

if ([envPath, bootstrapPath, mobileConfigPath, tvEnvPath].some(existsSync)) {
  throw new Error('Channel credentials already exist. Back them up; generation never overwrites them.');
}

const rawUrl = process.argv[2] ?? 'http://localhost:3000';
const portalUrl = new URL(rawUrl);
if (!['http:', 'https:'].includes(portalUrl.protocol) || portalUrl.username || portalUrl.password ||
    portalUrl.pathname !== '/' || portalUrl.search || portalUrl.hash) {
  throw new Error('Supply an HTTP(S) portal origin, for example https://portal.example.org');
}

const secret = () => randomBytes(32).toString('hex');
const jwtSecret = secret();
const authenticatorPassword = secret();
const now = Math.floor(Date.now() / 1000);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = role => {
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    iss: 'deptflow-postgres', role, iat: now, exp: now + 10 * 365 * 86400,
  })}`;
  return `${body}.${createHmac('sha256', jwtSecret).update(body).digest('base64url')}`;
};

const values = {
  PORTAL_URL: portalUrl.origin,
  BIND_IP: '127.0.0.1',
  POSTGRES_PASSWORD: secret(),
  AUTHENTICATOR_PASSWORD: authenticatorPassword,
  JWT_SECRET: jwtSecret,
  ANON_KEY: token('anon'),
  SERVICE_ROLE_KEY: token('service_role'),
  AUTH_SESSION_SECRET: secret(),
  NOTIFICATION_DISPATCH_KEY: secret(),
  CRON_SECRET: secret(),
};

const bootstrap = `-- Generated for a new, empty PostgreSQL volume. Keep this file private.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator login noinherit password '${authenticatorPassword}';
grant anon, authenticated, service_role to authenticator;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
    nullif(current_setting('request.jwt.claim.sub', true), '')
  ), '')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
`;

mkdirSync(privateDirectory, { recursive: true, mode: 0o700 });
writeFileSync(envPath, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
writeFileSync(bootstrapPath, bootstrap, { mode: 0o600, flag: 'wx' });
writeFileSync(mobileConfigPath, `// Copy only into a separate PostgreSQL-channel mobile checkout.
class SupabaseConfig {
  static const String supabaseUrl = String.fromEnvironment('POSTGRES_CHANNEL_URL', defaultValue: '${portalUrl.origin}');
  static const String supabaseAnonKey = '${values.ANON_KEY}';
  static const String backendUrl = String.fromEnvironment('BACKEND_URL', defaultValue: '${portalUrl.origin}');
}
`, { mode: 0o600, flag: 'wx' });
writeFileSync(tvEnvPath, `VITE_TV_APP_URL=${portalUrl.origin}
NEXT_PUBLIC_SUPABASE_URL=${portalUrl.origin}
NEXT_PUBLIC_SUPABASE_ANON_KEY=${values.ANON_KEY}
NEXT_PUBLIC_CMS_SUPABASE_URL=${portalUrl.origin}
NEXT_PUBLIC_CMS_SUPABASE_ANON_KEY=${values.ANON_KEY}
`, { mode: 0o600, flag: 'wx' });
console.log(`Created private PostgreSQL channel files for ${portalUrl.origin}.`);
console.log('Keep postgres-channel/.env and postgres-channel/private/ out of source control.');
