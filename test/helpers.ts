import { buildApp, type AppDependencies } from '../src/app.js';
import { createApiKey } from '../src/auth/apiKey.js';
import { contentHash, type ListingContent } from '../src/listings/contentHash.js';
import { createFakeRedis } from './fakeRedis.js';
import { createFakeStore } from './fakeStore.js';

export function makeListing(overrides: Partial<ListingContent> = {}) {
  const content: ListingContent = {
    mlsId: 'SYN-000001',
    title: '2 bed condo in Tidewell, Miami',
    city: 'Miami',
    community: 'Tidewell',
    intent: 'SALE',
    type: 'CONDO',
    status: 'ACTIVE',
    price: 400_000,
    originalPrice: null,
    beds: 2,
    baths: 2,
    sqft: 1000,
    daysOnMarket: 10,
    photoPath: '/photos/placeholder-1.svg',
    ...overrides,
  };
  return { ...content, contentHash: contentHash(content) };
}

export async function testApp(
  options: {
    listings?: ReturnType<typeof makeListing>[];
    config?: Partial<AppDependencies['config']>;
    ping?: () => Promise<unknown>;
    logger?: AppDependencies['logger'];
  } = {},
) {
  const store = createFakeStore(options.listings);
  const redis = createFakeRedis();
  const server = await buildApp({
    prisma: { ...store, $queryRaw: options.ping ?? (async () => [1]) },
    redis,
    config: {
      cursorSecret: 'test-cursor-secret',
      cursorMaxPages: 10,
      rateLimitKeyPerMin: 180,
      rateLimitIpPerMin: 300,
      trustProxy: false,
      ...options.config,
    },
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const { fullKey } = await createApiKey(store, { name: 'test' });
  const headers = { authorization: `Bearer ${fullKey}` };
  const get = (url: string) => server.inject({ url, headers });
  return { server, store, redis, headers, get };
}
