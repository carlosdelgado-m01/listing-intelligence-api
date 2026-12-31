import { connect, type AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { createApiKey, generateKey, revokeApiKey } from '../src/auth/apiKey.js';
import { Metrics } from '../src/metrics.js';
import { authPlugin } from '../src/plugins/auth.js';
import { createFakeStore } from './fakeStore.js';
import { testApp } from './helpers.js';

async function app(ping?: () => Promise<unknown>) {
  return (await testApp(ping ? { ping } : {})).server;
}

async function protectedApp(store = createFakeStore()) {
  const server = Fastify();
  server.get('/public', async (request) => ({ key: request.apiKey ?? null }));
  await server.register(async (scope) => {
    await scope.register(authPlugin, { prisma: store });
    scope.get('/private', async (request) => request.apiKey);
  });
  const get = (authorization?: string) =>
    server.inject({ url: '/private', headers: authorization ? { authorization } : {} });
  return { server, store, get };
}

describe('public routes', () => {
  it('reports ok when the database answers', async () => {
    const res = await (await app()).inject('/healthz');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('reports 503 without internals when the database is down', async () => {
    const down = await app(async () => {
      throw new Error('secret host refused');
    });
    const res = await down.inject('/healthz');
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('secret host');
  });

  it('serves placeholder photos 1 to 12 only', async () => {
    const server = await app();
    for (const n of [1, 12]) {
      const res = await server.inject(`/photos/placeholder-${n}.svg`);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('image/svg+xml');
      expect(res.body).toContain(`>${n}</text>`);
    }
    for (const n of ['0', '13', '01', 'x']) {
      const res = await server.inject(`/photos/placeholder-${n}.svg`);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('not_found');
    }
  });
});

describe('protected routes', () => {
  it.each(['/v1/listings?limit=999', '/v1/deals?minScore=abc', '/v1/listings/bad%20id'])(
    'answers 401 before validating %s',
    async (url) => {
      const { server, headers } = await testApp();
      expect((await server.inject(url)).statusCode).toBe(401);
      expect((await server.inject({ url, headers })).statusCode).toBe(400);
    },
  );
});

describe('framework errors', () => {
  it.each([
    ['/%zz', 400],
    ['/v1/listings/%E0%A4%A', 400],
    [`/v1/listings/${'a'.repeat(200)}`, 414],
  ])('answers %s in the shared error shape', async (url, status) => {
    const res = await (await app()).inject(url);
    expect(res.statusCode).toBe(status);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.json()).toEqual({ error: { code: 'bad_request', message: 'Invalid request URL' } });
  });

  it('answers a broken HTTP request in the shared error shape', async () => {
    const server = await app();
    await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      expect(server.server.requestTimeout).toBe(30_000);
      const { port } = server.server.address() as AddressInfo;
      const answer = await new Promise<string>((resolve, reject) => {
        let text = '';
        const socket = connect(port, '127.0.0.1', () => socket.write('NOT HTTP\r\n\r\n'));
        socket.on('data', (chunk) => (text += chunk.toString()));
        socket.on('close', () => resolve(text));
        socket.on('error', reject);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 400 /);
      expect(JSON.parse(answer.split('\r\n\r\n')[1] ?? '')).toEqual({
        error: { code: 'bad_request', message: 'Malformed HTTP request' },
      });
    } finally {
      await server.close();
    }
  });
});

describe('request id', () => {
  it('is generated, or echoed when the caller sends a safe one', async () => {
    const server = await app();
    const get = async (id?: string) =>
      (await server.inject({ url: '/nope', headers: id ? { 'x-request-id': id } : {} })).headers[
        'x-request-id'
      ];
    expect(await get()).toMatch(/^[0-9a-f-]{36}$/);
    expect(await get('trace-1')).toBe('trace-1');
    expect(await get('bad value')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('metrics', () => {
  it('counts by route pattern and status without leaking raw urls', async () => {
    const { server, headers } = await testApp();
    await server.inject({ url: '/v1/listings/one', headers });
    await server.inject({ url: '/v1/listings/two', headers });
    await server.inject('/unknown-path');
    const res = await server.inject('/metrics');
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('http_requests_total{route="/v1/listings/:id",status="404"} 2\n');
    expect(res.body).toContain('http_requests_total{route="unmatched",status="404"} 1\n');
    expect(res.body).toContain(
      'http_request_duration_seconds_bucket{route="/v1/listings/:id",le="+Inf"} 2\n',
    );
    expect(res.body).not.toContain('unknown-path');
  });

  it('renders cumulative buckets', () => {
    const metrics = new Metrics();
    for (const seconds of [0.004, 0.02, 9]) metrics.observe('/x', 200, seconds);
    const text = metrics.render();
    expect(text).toContain('_bucket{route="/x",le="0.005"} 1\n');
    expect(text).toContain('_bucket{route="/x",le="0.025"} 2\n');
    expect(text).toContain('_bucket{route="/x",le="5"} 2\n');
    expect(text).toContain('_bucket{route="/x",le="+Inf"} 3\n');
  });
});

describe('docs', () => {
  it('publishes a described, secured schema for every route', async () => {
    const server = await app();
    const res = await server.inject('/openapi.json');
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/healthz',
      '/metrics',
      '/photos/placeholder-{n}.svg',
      '/v1/deals',
      '/v1/listings',
      '/v1/listings/mls/{mlsId}',
      '/v1/listings/{id}',
    ]);
    expect(doc.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
    expect(Object.keys(doc.components.schemas).sort()).toEqual(['Error', 'Listing', 'Money']);
    for (const [path, { get }] of Object.entries<{ get: Record<string, unknown> }>(doc.paths)) {
      expect(get['description'], path).toBeTruthy();
      expect(get['security'], path).toEqual(path.startsWith('/v1') ? [{ bearerAuth: [] }] : undefined);
    }
  });

  it('serves the docs page without a key', async () => {
    const server = await app();
    const res = await server.inject('/docs/');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });
});

describe('auth plugin', () => {
  it('returns the identical 401 for every kind of bad key', async () => {
    const { store, get } = await protectedApp();
    const revoked = await createApiKey(store, { name: 'revoked' });
    await revokeApiKey(store, revoked.record.prefix);
    const expired = await createApiKey(store, { name: 'expired', expiresAt: new Date(0) });

    const responses = await Promise.all([
      get(),
      get('Basic abc'),
      get('Bearer'),
      get('Bearer nope'),
      get(`Bearer ${generateKey().fullKey}`),
      get(`Bearer ${revoked.fullKey}`),
      get(`Bearer ${expired.fullKey}`),
    ]);
    const expected = JSON.stringify({
      error: { code: 'unauthorized', message: 'Invalid or missing API key' },
    });
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.body).toBe(expected);
    }
  });

  it('returns 403 when the scope is missing', async () => {
    const { store, get } = await protectedApp();
    const { fullKey } = await createApiKey(store, { name: 'no scope', scopes: [] });
    const res = await get(`Bearer ${fullKey}`);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
    expect(store.touches).toBe(0);
    expect(store.rows[0]?.lastUsedAt).toBeNull();
  });

  it('attaches key info without the hash and leaves other routes public', async () => {
    const { server, store, get } = await protectedApp();
    const { fullKey, record } = await createApiKey(store, { name: 'demo' });
    const res = await get(`Bearer ${fullKey}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: record.id,
      name: 'demo',
      prefix: record.prefix,
      scopes: ['listings:read'],
    });
    expect((await server.inject('/public')).statusCode).toBe(200);
  });

  it('updates lastUsedAt once within the throttle window', async () => {
    const { store, get } = await protectedApp();
    const { fullKey } = await createApiKey(store, { name: 'demo' });
    await get(`Bearer ${fullKey}`);
    await get(`Bearer ${fullKey}`);
    expect(store.touches).toBe(1);
    expect(store.rows[0]?.lastUsedAt).toBeInstanceOf(Date);
  });

  it('does not wait for the lastUsedAt write or fail with it', async () => {
    const store = createFakeStore();
    const { fullKey } = await createApiKey(store, { name: 'demo' });
    const update = vi.spyOn(store.apiKey, 'updateMany');

    update.mockReturnValueOnce(new Promise(() => undefined));
    const { get } = await protectedApp(store);
    expect((await get(`Bearer ${fullKey}`)).statusCode).toBe(200);

    update.mockRejectedValueOnce(new Error('write failed'));
    expect((await get(`Bearer ${fullKey}`)).statusCode).toBe(200);
    expect(update).toHaveBeenCalledTimes(2);
  });
});
