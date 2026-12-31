import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { errorBody } from '../errors.js';

export const WINDOW_MS = 60_000;

/** The part of the Redis client the limiter needs. */
export interface RateLimitRedis {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * The window starts with the first request. INCR and PEXPIRE run as one atomic
 * script, and a counter that somehow lost its expiry gets a new one, so no
 * client can stay blocked forever.
 */
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

export async function hit(
  redis: RateLimitRedis,
  key: string,
): Promise<{ count: number; resetSeconds: number }> {
  const reply = await redis.eval(HIT_SCRIPT, 1, key, WINDOW_MS);
  const [count, ttl] = Array.isArray(reply) ? reply.map(Number) : [];
  if (!Number.isFinite(count) || !Number.isFinite(ttl)) throw new Error('Unexpected Redis reply');
  return { count: count as number, resetSeconds: Math.max(1, Math.ceil((ttl as number) / 1000)) };
}

export interface RateLimitOptions {
  redis: RateLimitRedis;
  /** Keeps counters of different limiters apart. */
  name: string;
  limit: number;
  /** Returns the client identity, or null to skip this limiter. */
  identify: (request: FastifyRequest) => string | null;
}

const plugin: FastifyPluginAsync<RateLimitOptions> = async (app, options) => {
  const { redis, name, limit, identify } = options;

  app.addHook('onRequest', async (request, reply) => {
    const identity = identify(request);
    if (identity === null) return;

    let result;
    try {
      result = await hit(redis, `ratelimit:${name}:${identity}`);
    } catch (err) {
      // Fail open: a read API that answers beats a perfect limit.
      request.log.warn({ err, limiter: name }, 'rate limiter unavailable, request allowed');
      return;
    }

    const { count, resetSeconds } = result;
    const remaining = Math.max(0, limit - count);
    const exceeded = count > limit;

    // With several limiters the headers describe the one closest to its limit.
    const current = reply.getHeader('ratelimit-remaining');
    if (exceeded || current === undefined || remaining <= Number(current)) {
      reply.headers({
        'ratelimit-limit': limit,
        'ratelimit-remaining': remaining,
        'ratelimit-reset': resetSeconds,
      });
    }

    if (exceeded) {
      return reply
        .code(429)
        .header('retry-after', resetSeconds)
        .send(errorBody('rate_limited', 'Too many requests, retry later'));
    }
  });
};

/** Applies to the scope that registers it, in registration order. */
export const rateLimitPlugin = Object.assign(plugin, {
  [Symbol.for('skip-override')]: true,
});
