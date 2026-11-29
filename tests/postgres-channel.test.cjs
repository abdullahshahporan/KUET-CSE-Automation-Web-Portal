const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { NextRequest } = require('next/server');
process.env.AUTH_SESSION_SECRET = 'postgres-channel-test-only-secret';

const rest = require('../src/app/rest/v1/[...path]/route.ts');
const storage = require('../src/app/storage/v1/object/[...segments]/route.ts');

test('generator gives the mobile build a PostgreSQL backend selection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deptflow-channel-'));
  const safeRoot = path.resolve(os.tmpdir()) + path.sep;
  assert.ok(path.resolve(root).startsWith(safeRoot));
  try {
    fs.copyFileSync(path.join(__dirname, '../postgres-channel/generate.mjs'), path.join(root, 'generate.mjs'));
    const result = spawnSync(process.execPath, ['generate.mjs', 'https://owner.example.org'], {
      cwd: root, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    const mobile = JSON.parse(fs.readFileSync(path.join(root, 'private/mobile-backend.json'), 'utf8'));
    assert.equal(mobile.DATA_BACKEND, 'postgres');
    assert.equal(mobile.POSTGRES_BACKEND_URL, 'https://owner.example.org');
    assert.equal(mobile.POSTGRES_ANON_KEY, Object.fromEntries(
      fs.readFileSync(path.join(root, '.env'), 'utf8').trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2))
    ).ANON_KEY);
    assert.equal(mobile.SERVICE_ROLE_KEY, undefined);
    assert.match(fs.readFileSync(path.join(root, 'private/tv.env'), 'utf8'), /^VITE_DATA_BACKEND=postgres$/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('PostgREST proxy is inert without the separate channel', async () => {
  delete process.env.POSTGREST_INTERNAL_URL;
  const request = new NextRequest('http://localhost/rest/v1/courses?select=id');
  const response = await rest.GET(request, { params: Promise.resolve({ path: ['courses'] }) });
  assert.equal(response.status, 404);
});

test('PostgREST proxy forwards query and JWT without changing the destination', async () => {
  const received = {};
  const server = http.createServer((request, response) => {
    received.path = request.url;
    received.authorization = request.headers.authorization;
    response.writeHead(206, { 'content-type': 'application/json', 'content-range': '0-0/1' });
    response.end('[{"id":1}]');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.POSTGREST_INTERNAL_URL = `http://127.0.0.1:${server.address().port}`;
    const request = new NextRequest('http://localhost/rest/v1/courses?select=id', {
      headers: { authorization: 'Bearer test-jwt' },
    });
    const response = await rest.GET(request, { params: Promise.resolve({ path: ['courses'] }) });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), '0-0/1');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(received.path, '/courses?select=id');
    assert.equal(received.authorization, 'Bearer test-jwt');
    assert.deepEqual(await response.json(), [{ id: 1 }]);
  } finally {
    delete process.env.POSTGREST_INTERNAL_URL;
    await new Promise(resolve => server.close(resolve));
  }
});

test('PostgREST proxy answers cross-origin preflight for TV clients', () => {
  const response = rest.OPTIONS();
  assert.equal(response.status, 204);
  assert.match(response.headers.get('access-control-allow-headers'), /authorization/);
});

test('local media serves images and rejects anonymous uploads', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deptflow-media-'));
  const safeRoot = path.resolve(os.tmpdir()) + path.sep;
  assert.ok(path.resolve(root).startsWith(safeRoot));
  try {
    process.env.LOCAL_MEDIA_DIR = root;
    const folder = path.join(root, 'cms-images', 'tv-events');
    fs.mkdirSync(folder, { recursive: true });
    const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    fs.writeFileSync(path.join(folder, 'sample.png'), png);
    const context = { params: Promise.resolve({ segments: ['public', 'cms-images', 'tv-events', 'sample.png'] }) };
    const read = await storage.GET(new NextRequest('http://localhost/storage/v1/object/public/cms-images/tv-events/sample.png'), context);
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('content-type'), 'image/png');
    const upload = await storage.POST(new NextRequest('http://localhost/storage/v1/object/cms-images/tv-events/new.png', {
      method: 'POST', body: png,
    }), { params: Promise.resolve({ segments: ['cms-images', 'tv-events', 'new.png'] }) });
    assert.equal(upload.status, 401);
  } finally {
    delete process.env.LOCAL_MEDIA_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
