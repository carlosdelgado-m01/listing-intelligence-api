import { describe, expect, it } from 'vitest';
import { dealReasons, dealSignals, findDeals, median, scoreDeal } from '../src/deals/score.js';
import { makeListing, testApp } from './helpers.js';

const row = (overrides: Parameters<typeof makeListing>[0] = {}) => {
  const listing = makeListing(overrides);
  return { ...listing, id: listing.mlsId };
};

/** Seven listings at the median price plus the given one. */
function group(overrides: Parameters<typeof makeListing>[0], peers = 7) {
  return [
    ...Array.from({ length: peers }, (_, i) =>
      row({ mlsId: `SYN-1${i}`, daysOnMarket: 0, ...pickGroup(overrides) }),
    ),
    row({ mlsId: 'SYN-DEAL', ...overrides }),
  ];
}

function pickGroup({ city = 'Miami', beds = 2 }: Parameters<typeof makeListing>[0] = {}) {
  return { city, beds };
}

describe('median', () => {
  it('handles odd, even and empty input', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow();
  });
});

describe('scoreDeal', () => {
  const score = (pctBelowMedian: number, pctDropFromOriginal: number, daysOnMarket: number) =>
    scoreDeal({ pctBelowMedian, pctDropFromOriginal, daysOnMarket });

  it('weights each signal and caps it', () => {
    expect(score(0, 0, 0)).toBe(0);
    expect(score(15, 0, 0)).toBe(25);
    expect(score(0, 12.5, 0)).toBe(15);
    expect(score(0, 0, 90)).toBe(10);
    expect(score(30, 25, 180)).toBe(100);
    expect(score(80, 90, 900)).toBe(100);
    expect(score(10, 0, 0)).toBe(16.7);
  });
});

describe('dealSignals', () => {
  it('is zero for prices above the median or the original', () => {
    const listing = { price: 110, originalPrice: 100, daysOnMarket: 3 };
    expect(dealSignals(listing, 100)).toEqual({
      pctBelowMedian: 0,
      pctDropFromOriginal: 0,
      daysOnMarket: 3,
    });
    expect(dealSignals({ ...listing, originalPrice: null }, 220).pctDropFromOriginal).toBe(0);
  });
});

describe('dealReasons', () => {
  it('explains every signal with numbers', () => {
    const listing = row({ price: 337_016, originalPrice: 371_982, daysOnMarket: 132 });
    const reasons = dealReasons(listing, dealSignals(listing, 412_000), {
      count: 64,
      medianPrice: 412_000,
    });
    expect(reasons).toEqual([
      '18.2% below the Miami condo 2 bed median of $412,000 across 64 comparable listings',
      'price dropped 9.4% from original $371,982',
      'listed 132 days',
    ]);
  });

  it('names studios and monthly rents, and skips empty signals', () => {
    const listing = row({ price: 1800, intent: 'RENT', type: 'APARTMENT', beds: 0, daysOnMarket: 0 });
    const context = { count: 9, medianPrice: 2000 };
    expect(dealReasons(listing, dealSignals(listing, 2000), context)).toEqual([
      '10.0% below the Miami apartment studio median of $2,000/mo across 9 comparable listings',
    ]);
    expect(dealReasons(listing, dealSignals(listing, 1000), context)).toEqual([]);
  });
});

describe('findDeals', () => {
  it('needs eight comparable listings', () => {
    const deal = { price: 280_000 };
    expect(findDeals(group(deal, 6), { limit: 10 })).toEqual([]);
    const [found, ...rest] = findDeals(group(deal), { limit: 10 });
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      listing: { mlsId: 'SYN-DEAL' },
      score: 51.1,
      comparables: { count: 8, medianPrice: 400_000, medianPricePerSqft: 400 },
    });
  });

  it('groups city names ignoring case', () => {
    const listings = group({ price: 280_000 }).map((listing, i) => ({
      ...listing,
      city: i % 2 === 0 ? 'Miami' : 'MIAMI',
    }));
    const [found] = findDeals(listings, { limit: 10 });
    expect(found?.comparables.count).toBe(8);
  });

  it('applies the default threshold, a custom one, the limit and the order', () => {
    const listings = [
      ...group({ price: 280_000 }),
      ...group({ city: 'Tampa', price: 360_000 }).map((l) => ({ ...l, id: `t-${l.id}` })),
    ];
    expect(findDeals(listings, { limit: 10 })).toHaveLength(1);
    const wide = findDeals(listings, { limit: 10, minScore: 10 });
    expect(wide.map((deal) => deal.listing.city)).toEqual(['Miami', 'Tampa']);
    expect(findDeals(listings, { limit: 1, minScore: 0 })).toHaveLength(1);
  });
});

describe('GET /v1/deals', () => {
  const listings = [
    ...group({ price: 280_000, originalPrice: 350_000, daysOnMarket: 90 }),
    makeListing({ mlsId: 'SYN-HIDDEN', price: 1000, status: 'PENDING' }),
  ];

  it('returns scored listings with reasons and ignores inactive ones', async () => {
    const { get } = await testApp({ listings });
    const res = await get('/v1/deals');
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([
      {
        listing: expect.objectContaining({ mlsId: 'SYN-DEAL', status: 'ACTIVE' }),
        score: 84,
        reasons: [
          '30.0% below the Miami condo 2 bed median of $400,000 across 8 comparable listings',
          'price dropped 20.0% from original $350,000',
          'listed 90 days',
        ],
        signals: { pctBelowMedian: 30, pctDropFromOriginal: 20, daysOnMarket: 90 },
        comparables: {
          count: 8,
          medianPrice: { amount: 400_000, currency: 'USD', period: null, display: '$400,000' },
          medianPricePerSqft: 400,
        },
      },
    ]);
  });

  it('filters by city, intent and minScore', async () => {
    const { get } = await testApp({ listings });
    const count = async (query: string) => (await get(`/v1/deals?${query}`)).json().data.length;
    expect(await count('city=miami')).toBe(1);
    expect(await count('city=Tampa')).toBe(0);
    expect(await count('intent=RENT')).toBe(0);
    expect(await count('minScore=84')).toBe(1);
    expect(await count('minScore=84.1')).toBe(0);
    expect(await count('minScore=0')).toBe(8);
    expect(await count('minScore=0&limit=3')).toBe(3);
  });

  it.each([
    'limit=51', 'limit=Infinity', 'limit=-Infinity', 'limit=1e999', 'minScore=Infinity',
    'minScore=-Infinity', 'minScore=1e999', 'minscore=10', 'unknown=1', 'city=%20',
  ])('rejects %s', async (query) => {
    const { get } = await testApp({ listings });
    const res = await get(`/v1/deals?${query}`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('bad_request');
  });
});
