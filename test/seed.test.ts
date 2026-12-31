import { describe, expect, it } from 'vitest';
import { contentHash } from '../src/listings/contentHash.js';
import { generateListings, PRICE_RANGE, SEED_CITIES, SEED_COUNT } from '../src/seed/generate.js';

const listings = generateListings();

function share(predicate: (listing: (typeof listings)[number]) => boolean): number {
  return listings.filter(predicate).length / listings.length;
}

describe('seed determinism', () => {
  it('produces identical output for the same seed', () => {
    expect(generateListings()).toEqual(listings);
  });

  it('produces different output for another seed', () => {
    expect(generateListings(50, 1)).not.toEqual(generateListings(50, 2));
  });

  it('keeps existing listings stable when the count grows', () => {
    expect(generateListings(100)).toEqual(listings.slice(0, 100));
  });
});

describe('seed distribution', () => {
  it('has 2000 listings with unique synthetic ids', () => {
    expect(SEED_COUNT).toBe(2000);
    expect(listings).toHaveLength(SEED_COUNT);
    expect(new Set(listings.map((l) => l.mlsId)).size).toBe(SEED_COUNT);
    expect(listings.every((l) => /^SYN-\d{6}$/.test(l.mlsId))).toBe(true);
  });

  it('covers every city evenly enough', () => {
    expect(SEED_CITIES).toHaveLength(8);
    for (const city of SEED_CITIES) {
      expect(share((l) => l.city === city)).toBeGreaterThan(0.08);
    }
  });

  it('keeps every field in range', () => {
    for (const l of listings) {
      const range = PRICE_RANGE[l.intent];
      expect(l.price).toBeGreaterThanOrEqual(range.min);
      expect(l.price).toBeLessThanOrEqual(range.max);
      expect(Number.isInteger(l.price)).toBe(true);
      if (l.originalPrice !== null) expect(l.originalPrice).toBeGreaterThan(l.price);
      expect(l.daysOnMarket).toBeGreaterThanOrEqual(0);
      expect(l.daysOnMarket).toBeLessThanOrEqual(240);
      expect(l.sqft).toBeGreaterThan(0);
      expect(l.baths).toBeGreaterThanOrEqual(1);
      expect(l.photoPath).toMatch(/^\/photos\/placeholder-([1-9]|1[0-2])\.svg$/);
    }
  });

  it('rarely hits the price limits', () => {
    const atLimit = share((l) => {
      const range = PRICE_RANGE[l.intent];
      return l.price === range.min || l.price === range.max;
    });
    expect(atLimit).toBeLessThan(0.03);
  });

  it('is mostly active and includes every status, intent and type', () => {
    expect(share((l) => l.status === 'ACTIVE')).toBeGreaterThan(0.7);
    expect(new Set(listings.map((l) => l.status)).size).toBe(4);
    expect(new Set(listings.map((l) => l.intent)).size).toBe(2);
    expect(new Set(listings.map((l) => l.type)).size).toBe(4);
  });

  it('includes price drops and missing communities in a minority of rows', () => {
    for (const value of [share((l) => l.originalPrice !== null), share((l) => l.community === null)]) {
      expect(value).toBeGreaterThan(0.05);
      expect(value).toBeLessThan(0.5);
    }
  });
});

describe('contentHash', () => {
  it('ignores key order and changes with the content', () => {
    const [listing] = listings;
    if (!listing) throw new Error('missing listing');
    const reordered = Object.fromEntries(Object.entries(listing).reverse()) as typeof listing;
    expect(contentHash(reordered)).toBe(listing.contentHash);
    expect(contentHash({ ...listing, price: listing.price + 1 })).not.toBe(listing.contentHash);
  });
});
