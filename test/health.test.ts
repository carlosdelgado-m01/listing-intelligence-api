import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PING_TIMEOUT_MS, PING_TTL_MS } from '../src/routes/health.js';
import { testApp } from './helpers.js';

describe('/healthz ping cache', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function countingApp(initial: () => Promise<unknown>) {
    const fake = { pings: 0, answer: initial };
    const { server } = await testApp({
      ping: () => {
        fake.pings += 1;
        return fake.answer();
      },
    });
    await server.ready();
    const status = async () => (await server.inject('/healthz')).statusCode;
    return { fake, status };
  }

  it('shares one ping between concurrent requests', async () => {
    let release = (_value: unknown) => {};
    const { fake, status } = await countingApp(
      () => new Promise((resolve) => (release = resolve)),
    );
    const flood = Array.from({ length: 50 }, status);
    await vi.waitFor(() => expect(fake.pings).toBe(1));
    release([1]);
    expect(new Set(await Promise.all(flood))).toEqual(new Set([200]));
    expect(fake.pings).toBe(1);
  });

  it('reuses a result for 3 seconds, failures included', async () => {
    const { fake, status } = await countingApp(async () => {
      throw new Error('down');
    });
    expect([await status(), await status()]).toEqual([503, 503]);
    expect(fake.pings).toBe(1);

    fake.answer = async () => [1];
    vi.advanceTimersByTime(PING_TTL_MS - 1);
    expect(await status()).toBe(503);
    vi.advanceTimersByTime(1);
    expect([await status(), await status()]).toEqual([200, 200]);
    expect(fake.pings).toBe(2);
  });

  it('gives up on a stuck ping and recovers', async () => {
    const { fake, status } = await countingApp(() => new Promise(() => undefined));
    const stuck = status();
    await vi.waitFor(() => expect(fake.pings).toBe(1));
    vi.advanceTimersByTime(PING_TIMEOUT_MS);
    expect(await stuck).toBe(503);

    fake.answer = async () => [1];
    vi.advanceTimersByTime(PING_TTL_MS);
    expect(await status()).toBe(200);
  });
});
