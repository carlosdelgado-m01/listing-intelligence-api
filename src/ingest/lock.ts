import { createPrisma } from '../db.js';

/** Arbitrary but fixed: every ingest run against a database competes for it. */
const INGEST_LOCK_KEY = 7_203_001;

export class IngestLockedError extends Error {
  constructor() {
    super('Another ingest is already running against this database, try again when it finishes');
  }
}

/**
 * Runs the callback while holding a Postgres advisory lock. The lock belongs to
 * a database session, so it needs a direct connection (not a transaction pooler)
 * and a client of its own with exactly one connection that is never recycled.
 * If the process dies, Postgres ends the session and frees the lock.
 */
export async function withIngestLock<T>(databaseUrl: string, run: () => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl);
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('max_idle_connection_lifetime', '0');
  const session = createPrisma(url.href);
  try {
    const [row] = await session.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(${INGEST_LOCK_KEY}::bigint) AS locked`;
    if (!row?.locked) throw new IngestLockedError();
    try {
      return await run();
    } finally {
      // A failed unlock must not hide the result: disconnecting frees the lock too.
      await session.$queryRaw`SELECT pg_advisory_unlock(${INGEST_LOCK_KEY}::bigint)`.catch(
        () => undefined,
      );
    }
  } finally {
    await session.$disconnect();
  }
}
