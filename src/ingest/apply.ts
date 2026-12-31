import { pickContent, type ListingContent } from '../listings/contentHash.js';
import { detectChanges, type ListingEvent } from './changes.js';
import { withHash, type Feed } from './feed.js';
import { validateFeed } from './validate.js';

type StoredListing = ListingContent & { contentHash: string };

/** The part of the Prisma client ingestion needs. */
export interface IngestStore {
  listing: {
    findMany(args: { where: { mlsId: { in: string[] } } }): Promise<StoredListing[]>;
    upsert(args: {
      where: { mlsId: string };
      create: StoredListing;
      update: StoredListing;
    }): Promise<unknown>;
  };
  ingestEvent: {
    createMany(args: { data: ListingEvent[] }): Promise<unknown>;
  };
  $transaction(operations: Promise<unknown>[]): Promise<unknown>;
}

export interface IngestSummary {
  created: number;
  updated: number;
  withdrawn: number;
  unchanged: number;
  events: number;
}

/**
 * Applying the same feed again changes nothing. Each listing is written in one
 * transaction with its events, so a run that stops halfway can be repeated
 * without losing or duplicating events. An invalid feed is rejected before any
 * write. Runs must not overlap: against a real database, call this inside
 * withIngestLock.
 */
export async function applyFeed(store: IngestStore, feed: Feed): Promise<IngestSummary> {
  validateFeed(feed);
  const summary: IngestSummary = { created: 0, updated: 0, withdrawn: 0, unchanged: 0, events: 0 };
  const mlsIds = [...feed.listings.map((listing) => listing.mlsId), ...feed.withdrawals];
  const rows = await store.listing.findMany({ where: { mlsId: { in: mlsIds } } });
  const stored = new Map(rows.map((row) => [row.mlsId, row]));

  async function apply(content: ListingContent): Promise<void> {
    const { mlsId } = content;
    const existing = stored.get(mlsId) ?? null;
    const incoming = withHash(content);
    const events =
      existing?.contentHash === incoming.contentHash ? [] : detectChanges(existing, incoming);
    if (events.length === 0) {
      summary.unchanged += 1;
      return;
    }

    await store.$transaction([
      store.listing.upsert({ where: { mlsId }, create: incoming, update: incoming }),
      store.ingestEvent.createMany({ data: events }),
    ]);
    stored.set(mlsId, incoming);
    summary.events += events.length;
    if (existing === null) summary.created += 1;
    else if (events.some((event) => event.kind === 'WITHDRAWN')) summary.withdrawn += 1;
    else summary.updated += 1;
  }

  for (const listing of feed.listings) await apply(pickContent(listing));
  for (const mlsId of feed.withdrawals) {
    const existing = stored.get(mlsId);
    // Withdrawing a listing that was never stored has nothing to change.
    if (existing) await apply({ ...pickContent(existing), status: 'WITHDRAWN' });
    else summary.unchanged += 1;
  }
  return summary;
}
