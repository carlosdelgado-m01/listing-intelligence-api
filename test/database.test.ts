import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/db.js';
import { applyFeed } from '../src/ingest/apply.js';
import { generateFeed } from '../src/ingest/feed.js';
import { IngestLockedError, withIngestLock } from '../src/ingest/lock.js';
import { searchListings, type ListingFilters } from '../src/listings/search.js';
import { generateListings } from '../src/seed/generate.js';
import { makeListing } from './helpers.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];

/** Runs in a schema of its own, so existing data in the database is never touched. */
describe.skipIf(!databaseUrl)('with a real database', () => {
  const schema = `test_${randomBytes(6).toString('hex')}`;
  const url = new URL(databaseUrl ?? 'postgresql://unused');
  url.searchParams.set('schema', schema);
  const prisma = createPrisma(url.href);
  const options = { secret: 'test-cursor-secret', maxPages: 100 };

  const search = (filters: ListingFilters, limit = 50, cursor?: string) =>
    searchListings(prisma, { filters, limit, cursor }, options);

  const run = (script: string, ...args: string[]) =>
    execFileSync(process.execPath, [script, ...args], {
      env: { ...process.env, DATABASE_URL: url.href, LOG_LEVEL: 'silent' },
      stdio: 'pipe',
    });
  const seedIfEmpty = () => run('node_modules/tsx/dist/cli.mjs', 'src/seed/run.ts', '--if-empty');

  const ingest = () =>
    spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/ingest/run.ts'], {
      env: { ...process.env, DATABASE_URL: url.href },
      encoding: 'utf8',
    });
  let ingestBeforeSeed: ReturnType<typeof ingest>;

  beforeAll(() => {
    run('node_modules/prisma/build/index.js', 'migrate', 'deploy');
    ingestBeforeSeed = ingest();
    seedIfEmpty();
  }, 60_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await prisma.$disconnect();
  });

  it('refuses to ingest into an empty table', () => {
    expect(ingestBeforeSeed.status).toBe(1);
    expect(ingestBeforeSeed.stderr).toMatch(/^The listings table is empty\. Seed it first/);
  });

  it('allows one ingest at a time and frees the lock after success and failure', async () => {
    await withIngestLock(url.href, async () => {
      await expect(withIngestLock(url.href, async () => 'second')).rejects.toThrow(
        IngestLockedError,
      );
      const blocked = ingest();
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toMatch(/^Another ingest is already running/);
    });
    const failing = withIngestLock(url.href, async () => {
      throw new Error('boom');
    });
    await expect(failing).rejects.toThrow('boom');
    expect(await withIngestLock(url.href, async () => 'free')).toBe('free');
  }, 30_000);

  it('pages through every active listing exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await search({}, 50, cursor);
      seen.push(...page.rows.map((row) => row.mlsId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const active = generateListings().filter((listing) => listing.status === 'ACTIVE');
    expect(seen).toHaveLength(active.length);
    expect(new Set(seen)).toEqual(new Set(active.map((listing) => listing.mlsId)));
  });

  it('treats LIKE wildcards in text filters literally', async () => {
    const mlsId = 'SYN-800001';
    await prisma.listing.create({ data: makeListing({ mlsId, title: '100%_real \\ title' }) });
    try {
      for (const q of ['100%_REAL', '%_', '\\']) {
        expect((await search({ q })).rows.map((row) => row.mlsId)).toEqual([mlsId]);
      }
      expect((await search({ city: 'M%' })).rows).toEqual([]);
      expect((await search({ city: 'miam_' })).rows).toEqual([]);
      expect((await search({ city: 'MIAMI' })).rows.length).toBeGreaterThan(0);
    } finally {
      await prisma.listing.delete({ where: { mlsId } });
    }
  });

  it('ingests once, stays unchanged after, and survives a restart seed', async () => {
    const feed = generateFeed();
    expect(await applyFeed(prisma, feed)).toEqual({
      created: 30, updated: 85, withdrawn: 15, unchanged: 0, events: 130,
    });
    const again = { created: 0, updated: 0, withdrawn: 0, unchanged: 130, events: 0 };
    expect(await applyFeed(prisma, feed)).toEqual(again);
    seedIfEmpty();
    expect(await applyFeed(prisma, feed)).toEqual(again);
    expect(await prisma.ingestEvent.count()).toBe(130);
    expect(await prisma.listing.count()).toBe(2030);
  }, 30_000);
});
