import type { ListingContent } from '../listings/contentHash.js';
import { MAX_INT } from '../schemas.js';
import type { Feed } from './feed.js';

const MAX_REPORTED = 10;

/** A feed that must not be applied. The message lists what is wrong with it. */
export class InvalidFeedError extends Error {
  constructor(readonly problems: readonly string[]) {
    const shown = problems.slice(0, MAX_REPORTED).map((problem) => `- ${problem}`);
    const hidden = problems.length - shown.length;
    if (hidden > 0) shown.push(`- and ${hidden} more`);
    super(`Invalid feed, nothing was written:\n${shown.join('\n')}`);
  }
}

/** Whole numbers must also fit the Postgres integer column they are stored in. */
function isInteger(value: number, min: number): boolean {
  return Number.isInteger(value) && value >= min && value <= MAX_INT;
}

function invalidFields(listing: ListingContent): string[] {
  const { price, originalPrice, beds, baths, sqft, daysOnMarket } = listing;
  const valid = {
    price: isInteger(price, 1),
    originalPrice: originalPrice === null || isInteger(originalPrice, 1),
    beds: isInteger(beds, 0),
    baths: Number.isFinite(baths) && baths > 0,
    sqft: isInteger(sqft, 1),
    daysOnMarket: isInteger(daysOnMarket, 0),
  };
  return Object.entries(valid).flatMap(([field, ok]) => (ok ? [] : [field]));
}

function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const id of ids) (seen.has(id) ? repeated : seen).add(id);
  return [...repeated];
}

/** Throws InvalidFeedError. Each MLS id may appear once in the whole feed. */
export function validateFeed({ listings, withdrawals }: Feed): void {
  const listed = listings.map((listing) => listing.mlsId);
  const listedIds = new Set(listed);
  const problems = [
    ...duplicates(listed).map((id) => `${id}: listed more than once`),
    ...duplicates(withdrawals).map((id) => `${id}: withdrawn more than once`),
    ...[...new Set(withdrawals)]
      .filter((id) => listedIds.has(id))
      .map((id) => `${id}: both listed and withdrawn`),
    ...listings.flatMap((listing) =>
      invalidFields(listing).map(
        (field) => `${listing.mlsId}: ${field} is out of range (${String(listing[field as keyof ListingContent])})`,
      ),
    ),
  ];
  if (problems.length > 0) throw new InvalidFeedError(problems);
}
