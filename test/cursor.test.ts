import { describe, expect, it } from 'vitest';
import {
  decodeCursor,
  encodeCursor,
  hashFilters,
  type CursorPayload,
} from '../src/listings/cursor.js';

const options = { secret: 'secret-a', maxPages: 10 };
const filterHash = hashFilters({ city: 'miami', minPrice: 100 });
const payload: CursorPayload = { v: 1, lastId: 'abc', lastPrice: 2500, page: 2, filterHash };
const invalid = expect.objectContaining({ statusCode: 400, code: 'invalid_cursor' });

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a failure');
}

describe('hashFilters', () => {
  it('ignores key order and undefined values but not value types or values', () => {
    expect(hashFilters({ minPrice: 100, q: undefined, city: 'miami' })).toBe(filterHash);
    expect(hashFilters({ city: 'miami', minPrice: 101 })).not.toBe(filterHash);
    expect(hashFilters({ a: 1 })).not.toBe(hashFilters({ a: '1' }));
  });
});

describe('cursor', () => {
  const cursor = encodeCursor(payload, options.secret);
  const [body = '', signature = ''] = cursor.split('.');

  it('round trips and is url safe', () => {
    expect(cursor).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(decodeCursor(cursor, filterHash, options)).toEqual(payload);
  });

  it('rejects a change to any character', () => {
    for (let i = 0; i < cursor.length; i += 1) {
      const changed = cursor.slice(0, i) + (cursor[i] === 'A' ? 'B' : 'A') + cursor.slice(i + 1);
      expect(failure(() => decodeCursor(changed, filterHash, options))).toEqual(invalid);
    }
  });

  it('rejects a payload edited without the secret', () => {
    const forged = Buffer.from(JSON.stringify({ ...payload, page: 3 })).toString('base64url');
    expect(failure(() => decodeCursor(`${forged}.${signature}`, filterHash, options))).toEqual(
      invalid,
    );
  });

  it.each(['', '.', 'abc', `${body}.`, `.${signature}`, `${cursor}.x`, `${cursor}=`])(
    'rejects malformed cursor %j',
    (value) => {
      expect(failure(() => decodeCursor(value, filterHash, options))).toEqual(invalid);
    },
  );

  it('rejects another secret, other filters and unknown versions', () => {
    const future = encodeCursor({ ...payload, v: 2 } as unknown as CursorPayload, options.secret);
    for (const run of [
      () => decodeCursor(encodeCursor(payload, 'secret-b'), filterHash, options),
      () => decodeCursor(cursor, hashFilters({ city: 'tampa' }), options),
      () => decodeCursor(future, filterHash, options),
    ]) {
      expect(failure(run)).toEqual(invalid);
    }
  });

  it('allows the last page and rejects the one after it', () => {
    const at = (page: number) => encodeCursor({ ...payload, page }, options.secret);
    expect(decodeCursor(at(10), filterHash, options).page).toBe(10);
    expect(failure(() => decodeCursor(at(11), filterHash, options))).toEqual(
      expect.objectContaining({ statusCode: 400, code: 'cursor_depth_exceeded' }),
    );
  });

  it.each([
    { page: 12 }, { page: 1e9 }, { page: 1 }, { page: 2.5 },
    { lastPrice: 2_147_483_648 }, { lastPrice: -2_147_483_649 }, { lastPrice: 1e300 },
    { lastPrice: 0.5 },
  ])('rejects a signed payload out of bounds: %j', (change) => {
    const signed = encodeCursor({ ...payload, ...change }, options.secret);
    expect(failure(() => decodeCursor(signed, filterHash, options))).toEqual(invalid);
  });

  it('accepts the largest Postgres integer as price', () => {
    const signed = encodeCursor({ ...payload, lastPrice: 2_147_483_647 }, options.secret);
    expect(decodeCursor(signed, filterHash, options).lastPrice).toBe(2_147_483_647);
  });
});
