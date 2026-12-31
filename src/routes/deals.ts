import type { ListingIntent } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import {
  DEFAULT_MIN_SCORE,
  findDeals,
  MIN_GROUP_SIZE,
  roundSignals,
  serializeComparables,
} from '../deals/score.js';
import { serializeListing } from '../listings/serialize.js';
import { equalsText, LISTING_SELECT, type ListingStore } from '../listings/store.js';
import {
  LIMIT_PARAM,
  LISTING_INTENTS,
  PROTECTED_ERRORS,
  PROTECTED_ROUTE,
  TEXT_FILTER,
} from '../schemas.js';

const schema = {
  ...PROTECTED_ROUTE,
  tags: ['deals'],
  summary: 'Rank active listings by deal score',
  description:
    'Compares each active listing with the active listings that share its city, intent, type ' +
    `and bedroom count. Groups with fewer than ${MIN_GROUP_SIZE} listings are skipped. The ` +
    'score, 0 to 100, gives up to 50 points for the percent below the group median (full at ' +
    '30), up to 30 for the percent dropped from the original price (full at 25) and up to 20 ' +
    'for days on market (full at 180).',
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: {
      city: { ...TEXT_FILTER, description: 'City name, ignoring case', examples: ['Miami'] },
      intent: { type: 'string', enum: LISTING_INTENTS, description: 'For sale or for rent' },
      limit: LIMIT_PARAM,
      minScore: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        default: DEFAULT_MIN_SCORE,
        description: 'Lowest score to return',
        examples: [40],
      },
    },
  },
  response: {
    200: {
      description: 'Deals, best score first',
      type: 'object',
      required: ['data'],
      properties: {
        data: {
          type: 'array',
          items: {
            type: 'object',
            required: ['listing', 'score', 'reasons', 'signals', 'comparables'],
            properties: {
              listing: { $ref: 'Listing#' },
              score: { type: 'number', examples: [56.3] },
              reasons: {
                type: 'array',
                items: { type: 'string' },
                examples: [
                  [
                    '18.2% below the Miami condo 2 bed median of $412,000 across 64 comparable listings',
                    'listed 132 days',
                  ],
                ],
              },
              signals: {
                type: 'object',
                properties: {
                  pctBelowMedian: { type: 'number', examples: [18.2] },
                  pctDropFromOriginal: { type: 'number', examples: [9.4] },
                  daysOnMarket: { type: 'integer', examples: [132] },
                },
              },
              comparables: {
                type: 'object',
                description: 'The group the listing belongs to, itself included',
                properties: {
                  count: { type: 'integer', examples: [64] },
                  medianPrice: { $ref: 'Money#' },
                  medianPricePerSqft: { type: 'number', examples: [361.4] },
                },
              },
            },
          },
        },
      },
    },
    ...PROTECTED_ERRORS,
  },
} as const;

interface DealsQuery {
  city?: string;
  intent?: ListingIntent;
  limit: number;
  minScore: number;
}

export const dealRoutes: FastifyPluginAsync<{ prisma: ListingStore }> = async (
  app,
  { prisma },
) => {
  app.get<{ Querystring: DealsQuery }>('/deals', { schema }, async (request) => {
    const { intent, limit, minScore } = request.query;
    const city = request.query.city?.trim();

    // One query, grouped in memory: fine for a few thousand active rows. To scale,
    // compute the medians in Postgres (percentile_cont with GROUP BY) into a
    // materialized view refreshed after each ingest, and join listings against it.
    // City and intent are part of the group key, so filtering keeps groups whole.
    const listings = await prisma.listing.findMany({
      where: {
        status: 'ACTIVE',
        ...(city ? { city: equalsText(city) } : {}),
        ...(intent ? { intent } : {}),
      },
      select: LISTING_SELECT,
    });

    return {
      data: findDeals(listings, { limit, minScore }).map((deal) => ({
        listing: serializeListing(deal.listing),
        score: deal.score,
        reasons: deal.reasons,
        signals: roundSignals(deal.signals),
        comparables: serializeComparables(deal.comparables, deal.listing),
      })),
    };
  });
};
