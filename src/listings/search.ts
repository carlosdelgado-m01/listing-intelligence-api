import type { ListingIntent, ListingType, Prisma } from '@prisma/client';
import { decodeCursor, encodeCursor, hashFilters, type CursorOptions } from './cursor.js';
import {
  containsText,
  equalsText,
  LISTING_SELECT,
  type ListingRow,
  type ListingStore,
} from './store.js';

export interface ListingFilters {
  q?: string;
  city?: string;
  type?: ListingType;
  intent?: ListingIntent;
  minPrice?: number;
  maxPrice?: number;
  minBeds?: number;
  minBaths?: number;
}

export interface ListingPage {
  rows: ListingRow[];
  hasMore: boolean;
  nextCursor: string | null;
}

/** Text filters ignore case and outer spaces, so equivalent requests share cursors. */
function normalize(filters: ListingFilters) {
  return {
    q: filters.q?.trim().toLowerCase() || undefined,
    city: filters.city?.trim().toLowerCase() || undefined,
    type: filters.type,
    intent: filters.intent,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    minBeds: filters.minBeds,
    minBaths: filters.minBaths,
  };
}

function buildWhere(filters: ReturnType<typeof normalize>): Prisma.ListingWhereInput[] {
  const { q, city, type, intent, minPrice, maxPrice, minBeds, minBaths } = filters;
  const where: Prisma.ListingWhereInput[] = [{ status: 'ACTIVE' }];
  if (q !== undefined) {
    const match = containsText(q);
    where.push({ OR: [{ title: match }, { city: match }, { community: match }] });
  }
  if (city !== undefined) where.push({ city: equalsText(city) });
  if (type !== undefined) where.push({ type });
  if (intent !== undefined) where.push({ intent });
  if (minPrice !== undefined) where.push({ price: { gte: minPrice } });
  if (maxPrice !== undefined) where.push({ price: { lte: maxPrice } });
  if (minBeds !== undefined) where.push({ beds: { gte: minBeds } });
  if (minBaths !== undefined) where.push({ baths: { gte: minBaths } });
  return where;
}

export async function searchListings(
  store: ListingStore,
  request: { filters: ListingFilters; limit: number; cursor?: string | undefined },
  options: CursorOptions,
): Promise<ListingPage> {
  const filters = normalize(request.filters);
  const filterHash = hashFilters(filters);
  const where = buildWhere(filters);

  let page = 1;
  if (request.cursor !== undefined) {
    const cursor = decodeCursor(request.cursor, filterHash, options);
    page = cursor.page;
    where.push({
      OR: [
        { price: { gt: cursor.lastPrice } },
        { price: cursor.lastPrice, id: { gt: cursor.lastId } },
      ],
    });
  }

  // One extra row tells whether another page exists without a count query.
  const found = await store.listing.findMany({
    where: { AND: where },
    orderBy: [{ price: 'asc' }, { id: 'asc' }],
    take: request.limit + 1,
    select: LISTING_SELECT,
  });
  const rows = found.slice(0, request.limit);
  const last = rows.at(-1);
  const hasMore = found.length > request.limit;

  // The cursor past the last allowed page is still issued: following it returns
  // cursor_depth_exceeded, so clients never mistake the cap for the end of data.
  const nextCursor =
    hasMore && last
      ? encodeCursor(
          { v: 1, lastId: last.id, lastPrice: last.price, page: page + 1, filterHash },
          options.secret,
        )
      : null;
  return { rows, hasMore, nextCursor };
}
