import { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ path: string[] }> };

const requestHeaderNames = [
  'authorization', 'apikey', 'accept', 'content-type', 'prefer', 'range',
  'content-range', 'accept-profile', 'content-profile', 'if-match', 'if-none-match',
];
const responseHeaderNames = [
  'content-type', 'content-range', 'range-unit', 'preference-applied', 'location',
  'etag', 'www-authenticate',
];
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, prefer, range, content-range, accept-profile, content-profile, x-client-info',
};

async function proxy(request: NextRequest, context: Context): Promise<Response> {
  const internalUrl = process.env.POSTGREST_INTERNAL_URL;
  if (!internalUrl) return new Response('PostgreSQL channel is disabled', { status: 404, headers: cors });

  const { path } = await context.params;
  if (!path?.length || path.some(segment => !segment || segment === '.' || segment === '..')) {
    return new Response('Invalid REST path', { status: 400, headers: cors });
  }

  try {
    const base = new URL(internalUrl);
    if (!['http:', 'https:'].includes(base.protocol)) throw new Error('Invalid PostgREST URL');
    const upstream = new URL(base);
    upstream.pathname = `/${path.map(encodeURIComponent).join('/')}`;
    upstream.search = request.nextUrl.search;

    const headers = new Headers();
    for (const name of requestHeaderNames) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const response = await fetch(upstream, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      cache: 'no-store',
      signal: request.signal,
    });
    const outgoing = new Headers({ 'Cache-Control': 'no-store', ...cors });
    for (const name of responseHeaderNames) {
      const value = response.headers.get(name);
      if (value) outgoing.set(name, value);
    }
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers: outgoing,
    });
  } catch (error) {
    console.error('PostgreSQL REST proxy failed:', error);
    return Response.json({ message: 'Database API unavailable' }, { status: 503, headers: cors });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export function OPTIONS() { return new Response(null, { status: 204, headers: cors }); }
