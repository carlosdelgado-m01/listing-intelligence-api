import { Redis } from 'ioredis';

/**
 * Commands fail fast instead of queueing while Redis is unreachable, so callers
 * can fail open without stalling requests.
 */
export function createRedis(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    // Covers a server that accepts connections but stops answering.
    commandTimeout: 500,
    retryStrategy: (attempt) => Math.min(attempt * 250, 10_000),
  });
}
