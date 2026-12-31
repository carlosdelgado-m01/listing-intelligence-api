import { describe, expect, it } from 'vitest';
import { encodeCursor, hashFilters } from '../src/listings/cursor.js';
import { generateListings } from '../src/seed/generate.js';
import { makeListing, testApp } from './helpers.js';

const id = (n: number) => `SYN-${String(n).padStart(6, '0')}`;

const catalog = [
  makeListing({ mlsId: id(1), price: 500_000, originalPrice: 550_000 }),
  makeListing({ mlsId: id(2), price: 300_000, beds: 1, baths: 1 }),
  makeListing({
    mlsId: id(3), price: 2500, intent: 'RENT', type: 'APARTMENT', city: 'Tampa',
    community: null, title: 'Studio apartment in Tampa', beds: 0, baths: 1,
  }),
  makeListing({ mlsId: id(4), price: 310_000, status: 'PENDING' }),
  makeListing({ mlsId: id(5), price: 320_000, status: 'CLOSED' }),
  makeListing({ mlsId: id(6), price: 330_000, status: 'WITHDRAWN' }),
];

async function idsFor(query: string): Promise<string[]> {
  const { get } = await testApp({ listings: catalog });
  const res = await get(`/v1/listings?${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data.map((listing: { mlsId: string }) => listing.mlsId);
}

describe('GET /v1/listings', () => {
  it('returns active listings by price in the documented shape', async () => {
    const { get } = await testApp({ listings: catalog });
    const body = (await get('/v1/listings')).json();
    expect(body.page).toEqual({ limit: 20, nextCursor: null, hasMore: false });
    expect(body.data.map((l: { mlsId: string }) => l.mlsId)).toEqual([id(3), id(2), id(1)]);
    expect(body.data[2]).toEqual({
      id: 'id-SYN-000001',
      mlsId: id(1),
      title: '2 bed condo in Tidewell, Miami',
      city: 'Miami',
      community: 'Tidewell',
      intent: 'SALE',
      type: 'CONDO',
      status: 'ACTIVE',
      price: { amount: 500_000, currency: 'USD', period: null, display: '$500,000' },
      originalPrice: { amount: 550_000, currency: 'USD', period: null, display: '$550,000' },
      beds: 2,
      baths: 2,
      sqft: 1000,
      daysOnMarket: 10,
      photoUrl: '/photos/placeholder-1.svg',
    });
    expect(body.data[0]).toMatchObject({
      community: null,
      price: { amount: 2500, currency: 'USD', period: 'month', display: '$2,500/mo' },
      originalPrice: null,
    });
  });

  it.each([
    ['q=TIDE', [2, 1]],
    ['q=studio', [3]],
    ['q=tampa', [3]],
    ['q=%20tampa%20', [3]],
    ['city=%20Miami', [2, 1]],
    ['q=%25', []],
    ['city=mIaMi', [2, 1]],
    ['city=mia', []],
    ['type=APARTMENT', [3]],
    ['intent=SALE', [2, 1]],
    ['minPrice=300000', [2, 1]],
    ['maxPrice=300000', [3, 2]],
    ['minBeds=2', [1]],
    ['minBaths=1.5', [1]],
    ['city=Miami&minPrice=300001&q=condo', [1]],
  ])('filters by %s', async (query, expected) => {
    expect(await idsFor(query)).toEqual(expected.map(id));
  });

  it.each([
    'limit=0', 'limit=51', 'limit=abc', 'type=CASTLE', 'intent=sale', 'minPrice=-1',
    'minPrice=9999999999', 'minBeds=1.5', 'q=', 'q=%00', 'city=a&city=b',
    ...['limit', 'minPrice', 'maxPrice', 'minBeds', 'minBaths'].flatMap((name) =>
      ['Infinity', '-Infinity', '1e999'].map((value) => `${name}=${value}`),
    ),
    'minBaths=2147483648', 'minprice=5', 'unknown=1', 'limit=5&page=2',
    'q=%20', 'q=%20%09%0A', 'q=%C2%A0', 'city=%20%20', 'q=%20%00', 'q=a%00',
  ])('rejects %s with a clean 400', async (query) => {
    const { get } = await testApp();
    const res = await get(`/v1/listings?${query}`);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: { code: 'bad_request', message: expect.stringMatching(/^querystring/) },
    });
  });
});

describe('pagination', () => {
  it('visits every active listing once, in order, even with equal prices', async () => {
    const listings = generateListings(120).map((l) =>
      makeListing({ ...l, price: 1000 + (l.price % 5) * 100 }),
    );
    const { get } = await testApp({ listings });
    const seen: { id: string; price: { amount: number } }[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const body = (await get(`/v1/listings?limit=20${query}`)).json();
      seen.push(...body.data);
      expect(body.page.hasMore).toBe(body.page.nextCursor !== null);
      cursor = body.page.nextCursor;
    } while (cursor);

    const expected = listings.filter((l) => l.status === 'ACTIVE').length;
    expect(new Set(seen.map((l) => l.id)).size).toBe(expected);
    expect(seen).toHaveLength(expected);
    const sorted = [...seen].sort(
      (a, b) => a.price.amount - b.price.amount || (a.id < b.id ? -1 : 1),
    );
    expect(seen).toEqual(sorted);
  });

  it('binds the cursor to equivalent filters only', async () => {
    const { get } = await testApp({ listings: catalog });
    const first = (await get('/v1/listings?limit=1&city=Miami')).json();
    const cursor = encodeURIComponent(first.page.nextCursor);

    const same = await get(`/v1/listings?limit=5&city=MIAMI&cursor=${cursor}`);
    expect(same.json().data.map((l: { mlsId: string }) => l.mlsId)).toEqual([id(1)]);

    for (const query of [`cursor=${cursor}`, `city=Tampa&cursor=${cursor}`, 'cursor=junk', 'cursor=']) {
      const res = await get(`/v1/listings?${query}`);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('invalid_cursor');
    }
  });

  it('stops at the configured depth', async () => {
    const { get } = await testApp({ listings: catalog, config: { cursorMaxPages: 2 } });
    const next = async (cursor?: string) =>
      get(`/v1/listings?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    const first = (await next()).json();
    const second = (await next(first.page.nextCursor)).json();
    expect(second.page.hasMore).toBe(true);
    const third = await next(second.page.nextCursor);
    expect(third.statusCode).toBe(400);
    expect(third.json().error.code).toBe('cursor_depth_exceeded');
  });

  it('rejects a signed cursor whose price does not fit the column', async () => {
    const { get } = await testApp({ listings: catalog });
    const cursor = encodeCursor(
      { v: 1, lastId: 'a', lastPrice: 2 ** 31, page: 2, filterHash: hashFilters({}) },
      'test-cursor-secret',
    );
    const res = await get(`/v1/listings?cursor=${cursor}`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_cursor');
  });
});

describe('listing detail', () => {
  it.each([[1, 200], [4, 200], [5, 404], [6, 404]])('listing %i answers %i', async (n, status) => {
    const { get } = await testApp({ listings: catalog });
    const byMls = await get(`/v1/listings/mls/${id(n)}`);
    const byId = await get(`/v1/listings/id-${id(n)}`);
    expect(byMls.statusCode).toBe(status);
    expect(byId.statusCode).toBe(status);
    expect(byId.body).toBe(byMls.body);
    if (status === 200) expect(byId.json().data.mlsId).toBe(id(n));
    else expect(byId.body).toBe((await get('/v1/listings/missing')).body);
  });
});
