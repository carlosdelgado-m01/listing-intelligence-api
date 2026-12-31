import { createHash } from 'node:crypto';
import type { ListingIntent, ListingStatus, ListingType } from '@prisma/client';

/** Every listing field that comes from the source feed. */
export interface ListingContent {
  mlsId: string;
  title: string;
  city: string;
  community: string | null;
  intent: ListingIntent;
  type: ListingType;
  status: ListingStatus;
  price: number;
  originalPrice: number | null;
  beds: number;
  baths: number;
  sqft: number;
  daysOnMarket: number;
  photoPath: string;
}

/** Fields are listed one by one so key order and extra keys cannot change the hash. */
export function contentHash(listing: ListingContent): string {
  const canonical = JSON.stringify([
    listing.mlsId,
    listing.title,
    listing.city,
    listing.community,
    listing.intent,
    listing.type,
    listing.status,
    listing.price,
    listing.originalPrice,
    listing.beds,
    listing.baths,
    listing.sqft,
    listing.daysOnMarket,
    listing.photoPath,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
