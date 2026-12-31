import type { FastifyPluginAsync } from 'fastify';

export interface DatabasePing {
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
}

const statusSchema = {
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string' } },
} as const;

export const healthRoutes: FastifyPluginAsync<{ prisma: DatabasePing }> = async (
  app,
  { prisma },
) => {
  app.get(
    '/healthz',
    { schema: { response: { 200: statusSchema, 503: statusSchema } } },
    async (request, reply) => {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return { status: 'ok' };
      } catch (err) {
        request.log.error({ err }, 'database ping failed');
        return reply.code(503).send({ status: 'unavailable' });
      }
    },
  );
};
