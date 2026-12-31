import type { IngestEventKind } from '@prisma/client';
import type { ListingContent } from '../listings/contentHash.js';

type FieldValue = string | number | null;

export type EventDetail =
  | { field: string; from: FieldValue; to: FieldValue }
  | { summary: string }
  | { fields: string[] };

export interface ListingEvent {
  mlsId: string;
  kind: IngestEventKind;
  detail: EventDetail;
}

const OTHER_FIELDS = [
  'title', 'city', 'community', 'intent', 'type', 'originalPrice', 'beds', 'baths', 'sqft',
  'daysOnMarket', 'photoPath',
] as const satisfies readonly (keyof ListingContent)[];

/** Pure. Describes how incoming differs from the stored content, if at all. */
export function detectChanges(
  existing: ListingContent | null,
  incoming: ListingContent,
): ListingEvent[] {
  const { mlsId } = incoming;
  if (existing === null) {
    return [{ mlsId, kind: 'CREATED', detail: { summary: incoming.title } }];
  }

  const events: ListingEvent[] = [];
  const priceChanged = existing.price !== incoming.price;
  if (priceChanged) {
    events.push({
      mlsId,
      kind: 'PRICE_CHANGED',
      detail: { field: 'price', from: existing.price, to: incoming.price },
    });
  }
  if (existing.status !== incoming.status) {
    events.push({
      mlsId,
      kind: incoming.status === 'WITHDRAWN' ? 'WITHDRAWN' : 'STATUS_CHANGED',
      detail: { field: 'status', from: existing.status, to: incoming.status },
    });
  }
  const fields = OTHER_FIELDS.filter(
    (field) =>
      existing[field] !== incoming[field] &&
      // Recording the original price is part of a price change, not a second one.
      !(field === 'originalPrice' && priceChanged),
  );
  if (fields.length > 0) events.push({ mlsId, kind: 'UPDATED', detail: { fields } });
  return events;
}
