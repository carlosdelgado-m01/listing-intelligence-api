import type { FastifyInstance } from 'fastify';

export const LISTING_TYPES = ['SINGLE_FAMILY', 'CONDO', 'TOWNHOUSE', 'APARTMENT'] as const;
export const LISTING_INTENTS = ['SALE', 'RENT'] as const;
export const LISTING_STATUSES = ['ACTIVE', 'PENDING', 'CLOSED', 'WITHDRAWN'] as const;

/** Largest value of a Postgres integer column. */
export const MAX_INT = 2_147_483_647;

/**
 * Postgres text cannot hold NUL, so it is rejected before reaching a query. At
 * least one character must not be a space: a blank filter would match everything.
 */
export const TEXT_FILTER = {
  type: 'string',
  minLength: 1,
  maxLength: 100,
  pattern: '^\\s*[^\\s\\u0000][^\\u0000]*$',
} as const;

export const LIMIT_PARAM = {
  type: 'integer',
  minimum: 1,
  maximum: 50,
  default: 20,
  description: 'Maximum number of items to return',
  examples: [20],
} as const;

const errorSchema = {
  $id: 'Error',
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', description: 'Stable identifier', examples: ['invalid_cursor'] },
        message: {
          type: 'string',
          description: 'Explanation for humans',
          examples: ['The cursor is invalid for this request'],
        },
      },
    },
  },
} as const;

const moneySchema = {
  $id: 'Money',
  type: 'object',
  required: ['amount', 'currency', 'period', 'display'],
  properties: {
    amount: { type: 'integer', description: 'Whole US dollars', examples: [450000] },
    currency: { type: 'string', enum: ['USD'] },
    period: {
      type: ['string', 'null'],
      description: 'month for rentals, null for sales',
      examples: [null],
    },
    display: { type: 'string', examples: ['$450,000'] },
  },
} as const;

const listingSchema = {
  $id: 'Listing',
  type: 'object',
  required: [
    'id', 'mlsId', 'title', 'city', 'community', 'intent', 'type', 'status', 'price',
    'originalPrice', 'beds', 'baths', 'sqft', 'daysOnMarket', 'photoUrl',
  ],
  properties: {
    id: { type: 'string', examples: ['cmb1x2y3z0000abcd1234efgh'] },
    mlsId: { type: 'string', description: 'Synthetic identifier', examples: ['SYN-000123'] },
    title: { type: 'string', examples: ['2 bed condo in Tidewell, Miami'] },
    city: { type: 'string', examples: ['Miami'] },
    community: { type: ['string', 'null'], examples: ['Tidewell'] },
    intent: { type: 'string', enum: LISTING_INTENTS },
    type: { type: 'string', enum: LISTING_TYPES },
    status: { type: 'string', enum: LISTING_STATUSES },
    price: { $ref: 'Money#' },
    originalPrice: {
      description: 'Price before it changed, null when it never did',
      anyOf: [{ $ref: 'Money#' }, { type: 'null' }],
    },
    beds: { type: 'integer', description: 'Zero means studio', examples: [2] },
    baths: { type: 'number', examples: [1.5] },
    sqft: { type: 'integer', examples: [1140] },
    daysOnMarket: { type: 'integer', examples: [42] },
    photoUrl: {
      type: 'string',
      description: 'Absolute path on this host',
      examples: ['/photos/placeholder-3.svg'],
    },
  },
} as const;

export function addSharedSchemas(app: FastifyInstance): void {
  for (const schema of [errorSchema, moneySchema, listingSchema]) app.addSchema(schema);
}

export const PROTECTED_ROUTE = {
  security: [{ bearerAuth: [] }],
};

/** Error responses shared by every protected route. */
export const PROTECTED_ERRORS = {
  400: { description: 'Invalid parameters', $ref: 'Error#' },
  401: { description: 'Invalid or missing API key', $ref: 'Error#' },
  403: { description: 'The key lacks the required scope', $ref: 'Error#' },
  429: { description: 'Rate limit exceeded, see Retry-After', $ref: 'Error#' },
} as const;
