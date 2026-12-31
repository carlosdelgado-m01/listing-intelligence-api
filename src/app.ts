import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiKeyStore } from './auth/apiKey.js';
import { errorBody } from './errors.js';
import { authPlugin } from './plugins/auth.js';
import { healthRoutes, type DatabasePing } from './routes/health.js';
import { photoRoutes } from './routes/photos.js';

export interface AppDependencies {
  prisma: ApiKeyStore & DatabasePing;
  /** Reserved for the rate limiter. Nothing else may depend on Redis. */
  redis: Redis;
  logger?: NonNullable<FastifyServerOptions['logger']>;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(errorBody('not_found', 'Resource not found')),
  );

  app.setErrorHandler<FastifyError>((err, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      return reply.code(status).send(errorBody('bad_request', err.message));
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send(errorBody('internal_error', 'Internal server error'));
  });

  await app.register(healthRoutes, { prisma: deps.prisma });
  await app.register(photoRoutes);

  await app.register(
    async (v1) => {
      // Every route registered in this scope requires a key with listings:read.
      await v1.register(authPlugin, { prisma: deps.prisma });
    },
    { prefix: '/v1' },
  );

  return app;
}
