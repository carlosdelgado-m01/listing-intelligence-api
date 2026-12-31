import type { RateLimitRedis } from '../src/plugins/rateLimit.js';

/** Mirrors what the limiter script does, with a clock the test controls. */
export function createFakeRedis() {
  const counters = new Map<string, { count: number; expiresAt: number }>();
  const fake: RateLimitRedis & { now: number; failing: boolean } = {
    now: 0,
    failing: false,
    async eval(_script, _numKeys, key, windowMs) {
      if (fake.failing) throw new Error('connection refused');
      let entry = counters.get(String(key));
      if (!entry || entry.expiresAt <= fake.now) {
        entry = { count: 0, expiresAt: fake.now + Number(windowMs) };
        counters.set(String(key), entry);
      }
      entry.count += 1;
      return [entry.count, entry.expiresAt - fake.now];
    },
  };
  return fake;
}
