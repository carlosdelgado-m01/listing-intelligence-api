import type { FastifyPluginAsync } from 'fastify';
import { ApiError } from '../errors.js';
import type { CursorOptions } from '../listings/cursor.js';
import { searchListings, type ListingFilters } from '../listings/search.js';
import { serializeListing } from '../listings/serialize.js';
import { LISTING_SELECT, type ListingStore } from '../listings/store.js';
import {
  LIMIT_PARAM,
  LISTING_INTENTS,
  LISTING_TYPES,
  MAX_INT,
  PROTECTED_ERRORS,
  PROTECTED_ROUTE,
  TEXT_FILTER,
} from '../schemas.js';

export interface ListingRoutesOptions {
  prisma: ListingStore;
  cursor: CursorOptions;
}

const count = { type: 'integer', minimum: 0, maximum: MAX_INT } as const;

const searchSchema = {
  ...PROTECTED_ROUTE,
  tags: ['listings'],
  summary: 'Search active listings',
  description:
    'Returns active listings by ascending price. Pass page.nextCursor back as cursor, with ' +
    'the same filters, to read the next page. Pagination depth is limited: going past it ' +
    'returns 400 with code cursor_depth_exceeded.',
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: {
      q: {
        ...TEXT_FILTER,
        description: 'Text contained in title, city or community, ignoring case',
        examples: ['tidewell'],
      },
      city: { ...TEXT_FILTER, description: 'City name, ignoring case', examples: ['Miami'] },
      type: { type: 'string', enum: LISTING_TYPES, description: 'Property type' },
      intent: { type: 'string', enum: LISTING_INTENTS, description: 'For sale or for rent' },
      minPrice: { ...count, description: 'Lowest price in US dollars', examples: [200000] },
      maxPrice: { ...count, description: 'Highest price in US dollars', examples: [600000] },
      minBeds: { ...count, description: 'Fewest bedrooms', examples: [2] },
      minBaths: {
        type: 'number',
        minimum: 0,
        maximum: MAX_INT,
        description: 'Fewest bathrooms',
        examples: [1.5],
      },
      limit: LIMIT_PARAM,
      cursor: { type: 'string', description: 'Value of page.nextCursor from the previous page' },
    },
  },
  response: {
    200: {
      description: 'One page of listings',
      type: 'object',
      required: ['data', 'page'],
      properties: {
        data: { type: 'array', items: { $ref: 'Listing#' } },
        page: {
          type: 'object',
          required: ['limit', 'nextCursor', 'hasMore'],
          properties: {
            limit: { type: 'integer', examples: [20] },
            nextCursor: { type: ['string', 'null'] },
            hasMore: { type: 'boolean', examples: [true] },
          },
        },
      },
    },
    ...PROTECTED_ERRORS,
  },
} as const;

function detailSchema(param: string, description: string, example: string) {
  return {
    ...PROTECTED_ROUTE,
    tags: ['listings'],
    summary: `Get a listing by ${description}`,
    description:
      'Active and pending listings are visible. Closed and withdrawn listings return the ' +
      'same 404 as listings that do not exist.',
    params: {
      type: 'object',
      required: [param],
      properties: {
        [param]: {
          type: 'string',
          pattern: '^[A-Za-z0-9_-]{1,64}$',
          description,
          examples: [example],
        },
      },
    },
    response: {
      200: {
        description: 'The listing',
        type: 'object',
        required: ['data'],
        properties: { data: { $ref: 'Listing#' } },
      },
      ...PROTECTED_ERRORS,
      404: { description: 'Listing not found', $ref: 'Error#' },
    },
  };
}

export const listingRoutes: FastifyPluginAsync<ListingRoutesOptions> = async (
  app,
  { prisma, cursor: cursorOptions },
) => {
  app.get<{ Querystring: ListingFilters & { limit: number; cursor?: string } }>(
    '/listings',
    { schema: searchSchema },
    async (request) => {
      const { limit, cursor, ...filters } = request.query;
      const page = await searchListings(prisma, { filters, limit, cursor }, cursorOptions);
      return {
        data: page.rows.map(serializeListing),
        page: { limit, nextCursor: page.nextCursor, hasMore: page.hasMore },
      };
    },
  );

  async function findVisible(where: { id: string } | { mlsId: string }) {
    const row = await prisma.listing.findFirst({
      where: { ...where, status: { in: ['ACTIVE', 'PENDING'] } },
      select: LISTING_SELECT,
    });
    if (row === null) throw new ApiError(404, 'not_found', 'Listing not found');
    return { data: serializeListing(row) };
  }

  app.get<{ Params: { id: string } }>(
    '/listings/:id',
    { schema: detailSchema('id', 'listing id', 'cmb1x2y3z0000abcd1234efgh') },
    (request) => findVisible({ id: request.params.id }),
  );

  app.get<{ Params: { mlsId: string } }>(
    '/listings/mls/:mlsId',
    { schema: detailSchema('mlsId', 'synthetic MLS id', 'SYN-000123') },
    (request) => findVisible({ mlsId: request.params.mlsId }),
  );
};
