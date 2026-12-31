import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';
import { createRedis } from './redis.js';

const config = loadConfig();
const prisma = createPrisma(config.databaseUrl);
const redis = createRedis(config.redisUrl);
const app = await buildApp({ prisma, redis, config, logger: { level: config.logLevel } });

if (config.cursorSecretIsDefault) {
  app.log.warn('CURSOR_SECRET is not set, using the insecure local default');
}

redis.on('error', (err: Error) => app.log.warn({ err }, 'redis error'));

app.addHook('onClose', async () => {
  redis.disconnect();
  await prisma.$disconnect();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}

// The API starts without Redis; the client keeps retrying in the background.
redis.connect().catch(() => undefined);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.fatal({ err }, 'could not start');
  process.exit(1);
}
