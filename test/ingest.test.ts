import { describe, expect, it } from 'vitest';
import { applyFeed } from '../src/ingest/apply.js';
import { detectChanges } from '../src/ingest/changes.js';
import { generateFeed } from '../src/ingest/feed.js';
import { contentHash } from '../src/listings/contentHash.js';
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

  it('ignores repeated entries and withdrawals of unknown listings', async () => {
    const store = createFakeStore();
    const listing = makeListing();
    const summary = await applyFeed(store, {
      listings: [listing, listing],
      withdrawals: ['SYN-404404'],
    });
    expect(summary).toEqual({ created: 1, updated: 0, withdrawn: 0, unchanged: 2, events: 1 });
    expect(store.listings).toHaveLength(1);
  });
});
