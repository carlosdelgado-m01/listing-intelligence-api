import type { FastifyPluginAsync } from 'fastify';
import type { Metrics } from '../metrics.js';

const schema = {
  tags: ['operations'],
  summary: 'Request metrics',
  description: 'Request counters and latency histogram buckets in Prometheus text format.',
  response: {
    200: {
      description: 'Metrics',
      content: {
        'text/plain': {
          schema: {
            type: 'string',
            examples: ['http_requests_total{route="/v1/listings",status="200"} 42'],
          },
        },
      },
    },
  },
} as const;

export const metricsRoutes: FastifyPluginAsync<{ metrics: Metrics }> = async (
  app,
  { metrics },
) => {
  app.get('/metrics', { schema }, async (_request, reply) =>
    reply.type('text/plain; version=0.0.4; charset=utf-8').send(metrics.render()),
  );
};
