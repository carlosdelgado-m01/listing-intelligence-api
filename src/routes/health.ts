import type { FastifyPluginAsync } from 'fastify';

export interface DatabasePing {
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
}

export const PING_TTL_MS = 3000;
export const PING_TIMEOUT_MS = 2000;

/**
 * Remembers each result, failures included, and shares a running ping, so the
 * number of requests never decides how often Postgres is asked. The timeout
 * keeps one stuck ping from blocking every later check.
 */
function cachedPing(ping: () => Promise<unknown>, onError: (err: unknown) => void) {
  let last: { healthy: boolean; at: number } | null = null;
  let running: Promise<boolean> | null = null;

  async function check(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    let healthy = true;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Database ping timed out')), PING_TIMEOUT_MS);
      });
      await Promise.race([ping(), timeout]);
    } catch (err) {
      healthy = false;
      onError(err);
    } finally {
      clearTimeout(timer);
    }
    last = { healthy, at: performance.now() };
    running = null;
    return healthy;
  }

  return async (): Promise<boolean> => {
    if (last !== null && performance.now() - last.at < PING_TTL_MS) return last.healthy;
    running ??= check();
    return running;
  };
}

const statusSchema = {
  description: 'Service status',
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string', examples: ['ok'] } },
} as const;

export const healthRoutes: FastifyPluginAsync<{ prisma: DatabasePing }> = async (
  app,
  { prisma },
) => {
  const isHealthy = cachedPing(
    async () => prisma.$queryRaw`SELECT 1`,
    (err) => app.log.error({ err }, 'database ping failed'),
  );

  app.get(
    '/healthz',
    {
      schema: {
        tags: ['operations'],
        summary: 'Health check',
        description: 'Reports whether the API can reach its database. The result is cached for 3 seconds.',
        response: { 200: statusSchema, 503: statusSchema },
      },
    },
    async (_request, reply) => {
      if (await isHealthy()) return { status: 'ok' };
      return reply.code(503).send({ status: 'unavailable' });
    },
  );
};
