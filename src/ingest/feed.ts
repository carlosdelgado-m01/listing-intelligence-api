import { contentHash, pickContent, type ListingContent } from '../listings/contentHash.js';
import { generateListings, PRICE_RANGE } from '../seed/generate.js';
import { floatBetween, intBetween, mulberry32, type Random } from '../seed/prng.js';

/** Different from the main seed, so new listings do not repeat seeded ones. */
export const FEED_SEED = 20_260_202;

export const FEED_COUNTS = {
  created: 30,
  priceChanges: 60,
  statusChanges: 25,
  withdrawals: 15,
} as const;

const FIRST_NEW_ID = 900_001;

/** Listings carry absolute values, never increments, so a feed can be replayed. */
export interface Feed {
  listings: ListingContent[];
  /** MLS ids that left the source. */
  withdrawals: string[];
}

function shuffle<T>(random: Random, items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = intBetween(random, 0, i);
    [result[i], result[j]] = [result[j] as T, result[i] as T];
  }
  return result;
}

/** Mostly drops, some increases. The result always differs from the current price. */
function changePrice(random: Random, listing: ListingContent): ListingContent {
  const { min, max, step } = PRICE_RANGE[listing.intent];
  const isDrop = random() < 0.8;
  const factor = isDrop ? -floatBetween(random, 0.02, 0.12) : floatBetween(random, 0.01, 0.05);
  const steps = Math.max(1, Math.round((listing.price * Math.abs(factor)) / step));
  const delta = steps * step * Math.sign(factor);
  const target = listing.price + delta;
  const price = target < min || target > max ? listing.price - delta : target;
  return { ...listing, price, originalPrice: listing.originalPrice ?? listing.price };
}

/**
 * Pure: the same base and seed always produce the same feed. The base is the
 * last known content of existing listings, by default the seeded data set.
 */
export function generateFeed(
  base: readonly ListingContent[] = generateListings(),
  seed: number = FEED_SEED,
): Feed {
  const { created, priceChanges, statusChanges, withdrawals } = FEED_COUNTS;
  const random = mulberry32(seed);

  // Changes take disjoint slices, so every listing changes in one way only.
  const active = shuffle(
    random,
    base.filter((listing) => listing.status === 'ACTIVE'),
  ).map(pickContent);
  const needed = priceChanges + statusChanges + withdrawals;
  if (active.length < needed) throw new Error(`The feed needs ${needed} active base listings`);

  const repriced = active
    .slice(0, priceChanges)
    .map((listing) => changePrice(random, listing));
  const moved = active
    .slice(priceChanges, priceChanges + statusChanges)
    .map((listing): ListingContent => ({
      ...listing,
      status: random() < 0.7 ? 'PENDING' : 'CLOSED',
    }));
  const withdrawn = active.slice(priceChanges + statusChanges, needed);

  const added = generateListings(created, seed).map((listing, index): ListingContent => ({
    ...pickContent(listing),
    mlsId: `SYN-${FIRST_NEW_ID + index}`,
    status: 'ACTIVE',
    originalPrice: null,
    daysOnMarket: intBetween(random, 0, 3),
  }));

  return {
    listings: [...added, ...repriced, ...moved],
    withdrawals: withdrawn.map((listing) => listing.mlsId),
  };
}

export function withHash(content: ListingContent): ListingContent & { contentHash: string } {
  return { ...content, contentHash: contentHash(content) };
}
