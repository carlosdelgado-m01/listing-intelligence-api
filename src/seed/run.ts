import { parseArgs } from 'node:util';
import { pino } from 'pino';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { generateListings } from './generate.js';

const BATCH_SIZE = 100;

const { values: flags } = parseArgs({
  options: { 'if-empty': { type: 'boolean', default: false } },
});

const config = loadConfig();
const log = pino({ level: config.logLevel });
const prisma = createPrisma(config.databaseUrl);

/** Resets every seeded listing that differs from the generated data. */
async function seedAll(): Promise<void> {
  const listings = generateListings();

  // Rows that already match are skipped, so a second run writes nothing.
  const existing = await prisma.listing.findMany({ select: { mlsId: true, contentHash: true } });
  const hashes = new Map(existing.map((row) => [row.mlsId, row.contentHash]));
  const pending = listings.filter((listing) => hashes.get(listing.mlsId) !== listing.contentHash);

  for (let start = 0; start < pending.length; start += BATCH_SIZE) {
    await prisma.$transaction(
      pending.slice(start, start + BATCH_SIZE).map((listing) =>
        prisma.listing.upsert({
          where: { mlsId: listing.mlsId },
          create: listing,
          update: listing,
        }),
      ),
    );
  }

  log.info({ total: listings.length, written: pending.length }, 'seed complete');
}

/**
 * All batches share one transaction: a crash halfway leaves the table empty,
 * so the next start seeds again instead of keeping a partial data set.
 */
async function seedIfEmpty(): Promise<void> {
  if ((await prisma.listing.count()) > 0) {
    log.info('listings already present, seed skipped');
    return;
  }
  const listings = generateListings();
  const batches = [];
  for (let start = 0; start < listings.length; start += BATCH_SIZE) {
    batches.push(
      prisma.listing.createMany({
        data: listings.slice(start, start + BATCH_SIZE),
        skipDuplicates: true,
      }),
    );
  }
  const results = await prisma.$transaction(batches);
  const written = results.reduce((sum, { count }) => sum + count, 0);
  log.info({ total: listings.length, written }, 'seed complete');
}

try {
  await (flags['if-empty'] ? seedIfEmpty() : seedAll());
} catch (err) {
  log.error({ err }, 'seed failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
