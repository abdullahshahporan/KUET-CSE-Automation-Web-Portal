import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { NextRequest } from 'next/server';
import { requireServerSession } from '@/lib/serverAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ segments: string[] }> };
const maxBytes = 5 * 1024 * 1024;

function mimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(Buffer.from(bytes.subarray(0, 6)).toString('ascii'))) return 'image/gif';
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
      Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

async function mediaPath(context: Context, read: boolean): Promise<string | null> {
  const rootSetting = process.env.LOCAL_MEDIA_DIR;
  if (!rootSetting) return null;
  const { segments } = await context.params;
  const raw = segments ?? [];
  const parts = read ? raw.slice(1) : raw;
  if ((read && raw[0] !== 'public') || parts[0] !== 'cms-images' ||
      parts.length < 2 || parts.length > 20 ||
      parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part)) ||
      parts.join('/').length > 240) return null;
  const root = resolve(rootSetting);
  const file = resolve(root, ...parts);
  return file.startsWith(root + sep) ? file : null;
}

async function readImage(context: Context, head = false): Promise<Response> {
  const file = await mediaPath(context, true);
  if (!file) return new Response('Not found', { status: 404 });
  try {
    const bytes = await readFile(/* turbopackIgnore: true */ file);
    const type = mimeType(bytes);
    if (!type) return new Response('Not found', { status: 404 });
    return new Response(head ? null : new Uint8Array(bytes), {
      headers: {
        'Content-Type': type,
        'Content-Length': String(bytes.length),
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response('Not found', { status: 404 });
    console.error('Local media read failed:', error);
    return new Response('Media unavailable', { status: 503 });
  }
}

export async function GET(_request: NextRequest, context: Context) { return readImage(context); }
export async function HEAD(_request: NextRequest, context: Context) { return readImage(context, true); }

async function uploadImage(request: NextRequest, context: Context): Promise<Response> {
  const file = await mediaPath(context, false);
  if (!file) return new Response('Not found', { status: 404 });
  // The existing admin permission map scopes this feature under /api/tv-display.
  const scopedRequest = new NextRequest(new URL('/api/tv-display/storage-upload', request.url), {
    method: request.method, headers: request.headers,
  });
  const auth = await requireServerSession(scopedRequest, { adminLike: true });
  if (auth.response) return auth.response;
  if (Number(request.headers.get('content-length') || 0) > maxBytes) {
    return Response.json({ message: 'Image exceeds 5 MB' }, { status: 413 });
  }
  if (!request.body) return Response.json({ message: 'Image required' }, { status: 400 });

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        return Response.json({ message: 'Image exceeds 5 MB' }, { status: 413 });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks);
  if (!mimeType(bytes)) return Response.json({ message: 'PNG, JPEG, GIF, or WebP required' }, { status: 415 });

  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, file);
    const { segments } = await context.params;
    return Response.json({ Key: segments.join('/'), Id: randomUUID() }, { status: 200 });
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    console.error('Local media upload failed:', error);
    return Response.json({ message: 'Image could not be saved' }, { status: 503 });
  }
}

export const POST = uploadImage;
export const PUT = uploadImage;
