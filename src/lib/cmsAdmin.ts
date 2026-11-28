import 'server-only';
import { createClient } from '@supabase/supabase-js';

export function getCmsAdmin() {
  const url = process.env.NEXT_PUBLIC_CMS_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.CMS_SUPABASE_SECRET_KEY || process.env.CMS_SUPABASE_SERVICE_ROLE_KEY ||
    (url === process.env.NEXT_PUBLIC_SUPABASE_URL ? process.env.SUPABASE_SERVICE_ROLE_KEY : undefined);
  if (!url || !key) throw new Error('CMS server credentials are required');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      // New sb_secret keys authenticate as apikey, not as bearer JWTs.
      if (!key.startsWith('eyJ')) headers.delete('authorization');
      return fetch(input, { ...init, headers });
    } },
  });
}
