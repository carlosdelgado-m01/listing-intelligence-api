import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { applyFeed } from './apply.js';
import { generateFeed } from './feed.js';

const prisma = createPrisma(loadConfig().databaseUrl);

try {
  console.log(JSON.stringify(await applyFeed(prisma, generateFeed())));
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
