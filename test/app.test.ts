import Fastify from 'fastify';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createApiKey, generateKey, revokeApiKey } from '../src/auth/apiKey.js';
import { authPlugin } from '../src/plugins/auth.js';
import { createFakeStore } from './fakeStore.js';

const redis = {} as Redis;

function app(ping: () => Promise<unknown> = async () => [1]) {
  return buildApp({ prisma: { ...createFakeStore(), $queryRaw: ping }, redis });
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
