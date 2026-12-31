import { pino } from 'pino';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { generateListings } from './generate.js';

const BATCH_SIZE = 100;

const config = loadConfig();
const log = pino({ level: config.logLevel });
const prisma = createPrisma(config.databaseUrl);

try {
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
} catch (err) {
  log.error({ err }, 'seed failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
