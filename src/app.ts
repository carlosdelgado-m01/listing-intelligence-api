import { randomUUID } from 'node:crypto';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { ApiKeyStore } from './auth/apiKey.js';
import type { Config } from './config.js';
import { ApiError, errorBody } from './errors.js';
import type { ListingStore } from './listings/store.js';
import { Metrics } from './metrics.js';
import { authPlugin } from './plugins/auth.js';
import { registerDocs } from './plugins/docs.js';
import { rateLimitPlugin, type RateLimitRedis } from './plugins/rateLimit.js';
import { dealRoutes } from './routes/deals.js';
import { healthRoutes, type DatabasePing } from './routes/health.js';
import { listingRoutes } from './routes/listings.js';
import { metricsRoutes } from './routes/metrics.js';
import { photoRoutes } from './routes/photos.js';
import { addSharedSchemas } from './schemas.js';

export interface AppDependencies {
  prisma: ApiKeyStore & DatabasePing & ListingStore;
  /** Only the rate limiter may depend on Redis. */
  redis: RateLimitRedis;
  config: Pick<
    Config,
    'cursorSecret' | 'cursorMaxPages' | 'rateLimitKeyPerMin' | 'rateLimitIpPerMin'
  >;
  logger?: NonNullable<FastifyServerOptions['logger']>;
}

/** A caller may supply its own request id when it is safe to log and echo. */
function requestId(header: string | string[] | undefined): string {
  return typeof header === 'string' && /^[\w.-]{1,64}$/.test(header) ? header : randomUUID();
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { prisma, redis, config } = deps;
  const app = Fastify({
    logger: deps.logger ?? false,
    genReqId: (request) => requestId(request.headers['x-request-id']),
  });
  const metrics = new Metrics();

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? 'unmatched';
    metrics.observe(route, reply.statusCode, reply.elapsedTime / 1000);
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(errorBody('not_found', 'Resource not found')),
  );

  app.setErrorHandler<FastifyError | ApiError>((err, request, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.statusCode).send(errorBody(err.code, err.message));
    }
    const status = err.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      return reply.code(status).send(errorBody('bad_request', err.message));
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send(errorBody('internal_error', 'Internal server error'));
  });

  addSharedSchemas(app);
  await registerDocs(app);
  await app.register(healthRoutes, { prisma });
  await app.register(metricsRoutes, { metrics });
  await app.register(photoRoutes);

  await app.register(
    async (v1) => {
      // Hooks run in this order. The IP limit comes first so that guessing keys
      // is limited too; the key limit needs the key that auth resolved.
      await v1.register(rateLimitPlugin, {
        redis,
        name: 'ip',
        limit: config.rateLimitIpPerMin,
        identify: (request) => request.ip,
      });
      // Every route registered in this scope requires a key with listings:read.
      await v1.register(authPlugin, { prisma });
      await v1.register(rateLimitPlugin, {
        redis,
        name: 'key',
        limit: config.rateLimitKeyPerMin,
        identify: (request) => request.apiKey?.id ?? null,
      });

      await v1.register(listingRoutes, {
        prisma,
        cursor: { secret: config.cursorSecret, maxPages: config.cursorMaxPages },
      });
      await v1.register(dealRoutes, { prisma });
    },
    { prefix: '/v1' },
  );

  return app;
}
