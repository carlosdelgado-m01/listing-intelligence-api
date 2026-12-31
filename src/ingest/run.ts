import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { applyFeed } from './apply.js';
import { generateFeed } from './feed.js';
import { IngestLockedError, withIngestLock } from './lock.js';
import { InvalidFeedError } from './validate.js';

class NotSeededError extends Error {
  constructor() {
    super('The listings table is empty. Seed it first: pnpm seed (or node dist/seed/run.js)');
  }
}

const { databaseUrl } = loadConfig();
const prisma = createPrisma(databaseUrl);

try {
  const summary = await withIngestLock(databaseUrl, async () => {
    // The feed is a delta over the seeded data, so without it most rows would be wrong.
    if ((await prisma.listing.count()) === 0) throw new NotSeededError();
    return applyFeed(prisma, generateFeed());
  });
  console.log(JSON.stringify(summary));
} catch (err) {
  const isExpected =
    err instanceof NotSeededError ||
    err instanceof IngestLockedError ||
    err instanceof InvalidFeedError;
  console.error(isExpected ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
