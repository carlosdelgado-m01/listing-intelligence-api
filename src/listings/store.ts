import type { Prisma } from '@prisma/client';

/** Columns the API may expose. Internal columns such as contentHash stay out. */
export const LISTING_SELECT = {
  id: true,
  mlsId: true,
  title: true,
  city: true,
  community: true,
  intent: true,
  type: true,
  status: true,
  price: true,
  originalPrice: true,
  beds: true,
  baths: true,
  sqft: true,
  daysOnMarket: true,
  photoPath: true,
} as const satisfies Prisma.ListingSelect;

export type ListingRow = Prisma.ListingGetPayload<{ select: typeof LISTING_SELECT }>;

/** The part of the Prisma client the read routes need. */
export interface ListingStore {
  listing: {
    findMany(args: {
      where: Prisma.ListingWhereInput;
      orderBy?: ({ price: 'asc' } | { id: 'asc' })[];
      take?: number;
      select: typeof LISTING_SELECT;
    }): Promise<ListingRow[]>;
    findFirst(args: {
      where: Prisma.ListingWhereInput;
      select: typeof LISTING_SELECT;
    }): Promise<ListingRow | null>;
  };
}

/** Prisma turns these filters into ILIKE without escaping its wildcards. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function equalsText(value: string): Prisma.StringFilter<'Listing'> {
  return { equals: escapeLike(value), mode: 'insensitive' };
}

export function containsText(value: string): Prisma.StringFilter<'Listing'> {
  return { contains: escapeLike(value), mode: 'insensitive' };
}
