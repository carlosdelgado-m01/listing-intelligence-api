import type { ApiKeyRecord, ApiKeyStore } from '../src/auth/apiKey.js';
import type { ListingEvent } from '../src/ingest/changes.js';
import type { IngestStore } from '../src/ingest/apply.js';
import type { ListingContent } from '../src/listings/contentHash.js';
import type { ListingStore } from '../src/listings/store.js';

export type FakeListing = ListingContent & { id: string; contentHash: string };

function matchesFilter(value: unknown, filter: unknown): boolean {
  if (typeof filter !== 'object' || filter === null) return value === filter;
  return Object.entries(filter).every(([operator, operand]) => {
    // Case insensitive text operands arrive escaped for LIKE.
    const text = () => String(operand).replace(/\\(.)/g, '$1').toLowerCase();
    switch (operator) {
      case 'mode':
        return true;
      case 'equals':
        return typeof value === 'string' && value.toLowerCase() === text();
      case 'contains':
        return typeof value === 'string' && value.toLowerCase().includes(text());
      case 'in':
        return (operand as unknown[]).includes(value);
      case 'gt':
        return (value as number | string) > (operand as number | string);
      case 'gte':
        return (value as number) >= (operand as number);
      case 'lte':
        return (value as number) <= (operand as number);
      default:
        throw new Error(`Operator not supported by the fake: ${operator}`);
    }
  });
}

/** Evaluates the subset of Prisma where clauses the API builds. */
function matches(row: object, where: object): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'AND') return (filter as object[]).every((part) => matches(row, part));
    if (key === 'OR') return (filter as object[]).some((part) => matches(row, part));
    return matchesFilter((row as Record<string, unknown>)[key], filter);
  });
}

export type FakeStore = ApiKeyStore &
  ListingStore &
  IngestStore & {
    rows: ApiKeyRecord[];
    touches: number;
    listings: FakeListing[];
    events: ListingEvent[];
  };

/** In memory stand in for the parts of the Prisma client the API uses. */
export function createFakeStore(
  initial: readonly (ListingContent & { contentHash: string })[] = [],
): FakeStore {
  const rows: ApiKeyRecord[] = [];
  const listings: FakeListing[] = initial.map((row) => ({ ...row, id: `id-${row.mlsId}` }));
  const events: ListingEvent[] = [];
  const store: FakeStore = {
    rows,
    touches: 0,
    listings,
    events,
    listing: {
      async findMany(args: {
        where: object;
        orderBy?: object[];
        take?: number;
      }): Promise<FakeListing[]> {
        const found = listings.filter((row) => matches(row, args.where)).map((row) => ({ ...row }));
        if (args.orderBy) {
          found.sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : 1));
        }
        return found.slice(0, args.take);
      },
      async findFirst({ where }) {
        return listings.find((row) => matches(row, where)) ?? null;
      },
      async upsert({ where, create, update }) {
        const row = listings.find((candidate) => candidate.mlsId === where.mlsId);
        if (row) Object.assign(row, update);
        else listings.push({ ...create, id: `id-${create.mlsId}` });
      },
    },
    ingestEvent: {
      async createMany({ data }) {
        events.push(...data);
      },
    },
    $transaction: (operations) => Promise.all(operations),
    apiKey: {
      async create({ data }) {
        const row: ApiKeyRecord = {
          ...data,
          id: `key-${rows.length + 1}`,
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(),
        };
        rows.push(row);
        return { ...row };
      },
      async findUnique({ where }) {
        const row = rows.find((candidate) => candidate.keyHash === where.keyHash);
        return row ? { ...row } : null;
      },
      async updateMany({ where, data }) {
        if (data.lastUsedAt) store.touches += 1;
        const found = rows.filter(
          (row) =>
            (where.id === undefined || row.id === where.id) &&
            (where.prefix === undefined || row.prefix === where.prefix) &&
            (where.revokedAt === undefined || row.revokedAt === null) &&
            (where.OR === undefined ||
              where.OR.some(({ lastUsedAt }) =>
                lastUsedAt === null
                  ? row.lastUsedAt === null
                  : row.lastUsedAt !== null && row.lastUsedAt < lastUsedAt.lt,
              )),
        );
        for (const row of found) Object.assign(row, data);
        return { count: found.length };
      },
    },
  };
  return store;
}
