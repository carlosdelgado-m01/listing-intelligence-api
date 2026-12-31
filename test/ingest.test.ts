import { describe, expect, it } from 'vitest';
import { applyFeed } from '../src/ingest/apply.js';
import { detectChanges } from '../src/ingest/changes.js';
import { generateFeed } from '../src/ingest/feed.js';
import { InvalidFeedError } from '../src/ingest/validate.js';
import { contentHash, type ListingContent } from '../src/listings/contentHash.js';
import { generateListings } from '../src/seed/generate.js';
import { createFakeStore } from './fakeStore.js';
import { makeListing } from './helpers.js';

const base = generateListings();
const feed = generateFeed();

describe('generateFeed', () => {
  it('is deterministic', () => {
    expect(generateFeed()).toEqual(feed);
    expect(generateFeed(base, 7)).not.toEqual(feed);
  });

  it('holds the documented delta, one change per listing', () => {
    const byId = new Map(base.map((listing) => [listing.mlsId, listing]));
    const added = feed.listings.filter((listing) => !byId.has(listing.mlsId));
    const known = feed.listings.filter((listing) => byId.has(listing.mlsId));
    const kinds = known.map((l) => detectChanges(byId.get(l.mlsId) ?? null, l).map((e) => e.kind));

    expect(added).toHaveLength(30);
    expect(added.every((l) => /^SYN-9\d{5}$/.test(l.mlsId) && l.status === 'ACTIVE')).toBe(true);
    expect(kinds.filter((k) => k.join() === 'PRICE_CHANGED')).toHaveLength(60);
    expect(kinds.filter((k) => k.join() === 'STATUS_CHANGED')).toHaveLength(25);
    expect(known).toHaveLength(85);
    expect(feed.withdrawals).toHaveLength(15);
    const ids = [...feed.listings.map((l) => l.mlsId), ...feed.withdrawals];
    expect(new Set(ids).size).toBe(130);
  });

  it('uses only the ids it is given', () => {
    const subset = base.slice(500, 700);
    const allowed = new Set(subset.map((l) => l.mlsId));
    const small = generateFeed(subset);
    const touched = [...small.listings.slice(30).map((l) => l.mlsId), ...small.withdrawals];
    expect(touched.every((mlsId) => allowed.has(mlsId))).toBe(true);
    expect(() => generateFeed(base.slice(0, 20))).toThrow(/active base listings/);
  });
});

describe('detectChanges', () => {
  const existing = makeListing();

  it('returns nothing for equal content', () => {
    expect(detectChanges(existing, { ...existing })).toEqual([]);
  });

  it('describes each change', () => {
    const { mlsId } = existing;
    expect(detectChanges(null, existing)).toEqual([
      { mlsId, kind: 'CREATED', detail: { summary: existing.title } },
    ]);
    const incoming = {
      ...existing,
      price: 390_000,
      originalPrice: 400_000,
      status: 'PENDING' as const,
      sqft: 1001,
    };
    expect(detectChanges(existing, incoming)).toEqual([
      { mlsId, kind: 'PRICE_CHANGED', detail: { field: 'price', from: 400_000, to: 390_000 } },
      { mlsId, kind: 'STATUS_CHANGED', detail: { field: 'status', from: 'ACTIVE', to: 'PENDING' } },
      { mlsId, kind: 'UPDATED', detail: { fields: ['sqft'] } },
    ]);
    expect(detectChanges(existing, { ...existing, status: 'WITHDRAWN' })).toEqual([
      { mlsId, kind: 'WITHDRAWN', detail: { field: 'status', from: 'ACTIVE', to: 'WITHDRAWN' } },
    ]);
  });
});

describe('applyFeed', () => {
  it('applies the delta once and changes nothing the second time', async () => {
    const store = createFakeStore(base);
    expect(await applyFeed(store, feed)).toEqual({
      created: 30, updated: 85, withdrawn: 15, unchanged: 0, events: 130,
    });
    expect(store.listings).toHaveLength(2030);
    expect(store.listings.every((row) => row.contentHash === contentHash(row))).toBe(true);
    const withdrawn = new Set(feed.withdrawals);
    expect(
      store.listings.filter((row) => withdrawn.has(row.mlsId)).map((row) => row.status),
    ).toEqual(Array(15).fill('WITHDRAWN'));

    const before = structuredClone(store.listings);
    expect(await applyFeed(store, feed)).toEqual({
      created: 0, updated: 0, withdrawn: 0, unchanged: 130, events: 0,
    });
    expect(store.listings).toEqual(before);
    expect(store.events).toHaveLength(130);
  });

  it('ignores withdrawals of unknown listings', async () => {
    const store = createFakeStore();
    const summary = await applyFeed(store, {
      listings: [makeListing()],
      withdrawals: ['SYN-404404'],
    });
    expect(summary).toEqual({ created: 1, updated: 0, withdrawn: 0, unchanged: 1, events: 1 });
    expect(store.listings).toHaveLength(1);
  });
});

describe('feed validation', () => {
  const good = makeListing();
  const other = makeListing({ mlsId: 'SYN-000002' });

  async function rejection(listings: ListingContent[], withdrawals: string[] = []) {
    const store = createFakeStore([other]);
    const before = structuredClone(store.listings);
    const err: unknown = await applyFeed(store, { listings, withdrawals }).catch((e: unknown) => e);
    expect(store.listings).toEqual(before);
    expect(store.events).toEqual([]);
    expect(err).toBeInstanceOf(InvalidFeedError);
    return (err as InvalidFeedError).problems;
  }

  it('rejects repeated and overlapping ids before any write', async () => {
    expect(await rejection([good, other, good])).toEqual(['SYN-000001: listed more than once']);
    expect(await rejection([good], ['SYN-000002', 'SYN-000002'])).toEqual([
      'SYN-000002: withdrawn more than once',
    ]);
    expect(await rejection([good, other], ['SYN-000002'])).toEqual([
      'SYN-000002: both listed and withdrawn',
    ]);
  });

  it.each<Partial<ListingContent>>([
    { price: 0 }, { price: -1 }, { price: NaN }, { price: 2 ** 31 }, { price: 1.5 },
    { sqft: 0 }, { beds: -1 }, { baths: 0 }, { baths: Infinity }, { daysOnMarket: -1 },
    { originalPrice: 0 },
  ])('rejects %o even when it comes last', async (change) => {
    const [field = ''] = Object.keys(change);
    const problems = await rejection([good, makeListing({ mlsId: 'SYN-000003', ...change })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`SYN-000003: ${field} is out of range`);
  });

  it('accepts the lowest valid values', async () => {
    const lowest = makeListing({
      price: 1, originalPrice: 1, beds: 0, baths: 0.5, sqft: 1, daysOnMarket: 0,
    });
    const summary = await applyFeed(createFakeStore(), { listings: [lowest], withdrawals: [] });
    expect(summary.created).toBe(1);
  });
});
