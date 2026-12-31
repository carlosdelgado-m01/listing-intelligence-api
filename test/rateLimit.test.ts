import { describe, expect, it } from 'vitest';
import { createApiKey } from '../src/auth/apiKey.js';
import { testApp } from './helpers.js';

describe('rate limit', () => {
  it('reports the budget and answers 429 once the key limit is spent', async () => {
    const { get, redis } = await testApp({ config: { rateLimitKeyPerMin: 2 } });
    const first = await get('/v1/listings');
    expect(first.statusCode).toBe(200);
    expect(first.headers).toMatchObject({
      'ratelimit-limit': '2',
      'ratelimit-remaining': '1',
      'ratelimit-reset': '60',
    });
    expect(first.headers['retry-after']).toBeUndefined();
    expect((await get('/v1/listings')).headers['ratelimit-remaining']).toBe('0');

    redis.now = 20_500;
    const blocked = await get('/v1/listings');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('rate_limited');
    expect(blocked.headers).toMatchObject({
      'ratelimit-limit': '2',
      'ratelimit-remaining': '0',
      'ratelimit-reset': '40',
      'retry-after': '40',
    });

    redis.now = 60_000;
    expect((await get('/v1/listings')).statusCode).toBe(200);
  });

  it('counts each key on its own', async () => {
    const { server, get, store } = await testApp({ config: { rateLimitKeyPerMin: 1 } });
    await get('/v1/listings');
    expect((await get('/v1/listings')).statusCode).toBe(429);
    const { fullKey } = await createApiKey(store, { name: 'other' });
    const res = await server.inject({
      url: '/v1/listings',
      headers: { authorization: `Bearer ${fullKey}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it('limits by IP before auth, so failed keys count, and leaves public routes alone', async () => {
    const { server } = await testApp({ config: { rateLimitIpPerMin: 2 } });
    const status = async (url: string, remoteAddress = '10.0.0.1') =>
      (await server.inject({ url, remoteAddress })).statusCode;
    expect(await status('/v1/deals')).toBe(401);
    expect(await status('/v1/deals')).toBe(401);
    expect(await status('/v1/deals')).toBe(429);
    expect(await status('/v1/deals', '10.0.0.2')).toBe(401);
    expect(await status('/healthz')).toBe(200);
  });

  it('describes the limiter closest to its limit', async () => {
    const { get } = await testApp({ config: { rateLimitIpPerMin: 5, rateLimitKeyPerMin: 100 } });
    expect((await get('/v1/listings')).headers).toMatchObject({
      'ratelimit-limit': '5',
      'ratelimit-remaining': '4',
    });
  });

  it('fails open and logs when Redis errors', async () => {
    const lines: string[] = [];
    const { get, redis } = await testApp({
      config: { rateLimitKeyPerMin: 1 },
      logger: { level: 'warn', stream: { write: (line: string) => void lines.push(line) } },
    });
    redis.failing = true;
    for (let i = 0; i < 3; i += 1) {
      const res = await get('/v1/listings');
      expect(res.statusCode).toBe(200);
      expect(res.headers['ratelimit-limit']).toBeUndefined();
    }
    expect(lines.filter((line) => line.includes('rate limiter unavailable'))).toHaveLength(6);
  });
});
