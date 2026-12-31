import type { ApiKeyRecord, ApiKeyStore } from '../src/auth/apiKey.js';

/** In memory stand in for the Prisma apiKey delegate. */
export function createFakeStore(): ApiKeyStore & { rows: ApiKeyRecord[]; touches: number } {
  const rows: ApiKeyRecord[] = [];
  const store = {
    rows,
    touches: 0,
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
        const matches = rows.filter(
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
        for (const row of matches) Object.assign(row, data);
        return { count: matches.length };
      },
    },
  } satisfies ApiKeyStore & { rows: ApiKeyRecord[]; touches: number };
  return store;
}
