import type { FastifyPluginAsync } from 'fastify';
import { PLACEHOLDER_PHOTO_COUNT } from '../listings/photos.js';

export function placeholderSvg(n: number): string {
  const hue = Math.round((n * 360) / PLACEHOLDER_PHOTO_COUNT) % 360;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600" role="img">',
    `<title>Placeholder photo ${n}</title>`,
    `<rect width="800" height="600" fill="hsl(${hue}, 35%, 82%)"/>`,
    `<path d="M250 330 400 210l150 120v150H250z" fill="hsl(${hue}, 35%, 62%)"/>`,
    `<text x="400" y="425" font-family="sans-serif" font-size="88" text-anchor="middle" fill="#fff">${n}</text>`,
    '</svg>',
  ].join('');
}

const schema = {
  tags: ['photos'],
  summary: 'Placeholder photo',
  description: `Generated SVG image. Numbers 1 to ${PLACEHOLDER_PHOTO_COUNT} exist.`,
  params: {
    type: 'object',
    required: ['n'],
    properties: { n: { type: 'string', description: 'Photo number', examples: ['3'] } },
  },
  response: {
    200: {
      description: 'SVG image',
      content: { 'image/svg+xml': { schema: { type: 'string' } } },
    },
    404: { description: 'No such photo', $ref: 'Error#' },
  },
} as const;

export const photoRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { n: string } }>('/photos/placeholder-:n(^\\d+).svg', { schema }, async (request, reply) => {
    const n = Number(request.params.n);
    if (n < 1 || n > PLACEHOLDER_PHOTO_COUNT || String(n) !== request.params.n) {
      return reply.callNotFound();
    }
    return reply
      .type('image/svg+xml')
      .header('cache-control', 'public, max-age=86400')
      .send(placeholderSvg(n));
  });
};
