import { parseArgs } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import {
  createApiKey,
  isKeyUsable,
  KNOWN_SCOPES,
  LISTINGS_READ_SCOPE,
  revokeApiKey,
} from '../auth/apiKey.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';

const USAGE = `Usage:
  pnpm key:create --name <name> [--scopes <a,b>] [--expires-in-days <days>]
  pnpm key:revoke <prefix>
  pnpm key:list`;

const DAY_MS = 86_400_000;
const MAX_EXPIRY_DAYS = 3650;

class UsageError extends Error {}

function parseScopes(value: string): string[] {
  const scopes = [...new Set(value.split(',').map((scope) => scope.trim()).filter(Boolean))];
  if (scopes.length === 0) throw new UsageError('At least one scope is required');
  const unknown = scopes.filter((scope) => !KNOWN_SCOPES.includes(scope));
  if (unknown.length > 0) throw new UsageError(`Unknown scope: ${unknown.join(', ')}`);
  return scopes;
}

function parseExpiry(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    throw new UsageError(`--expires-in-days must be an integer from 1 to ${MAX_EXPIRY_DAYS}`);
  }
  return new Date(Date.now() + days * DAY_MS);
}

type Command = (prisma: PrismaClient) => Promise<void>;

function createCommand(args: string[]): Command {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: 'string' },
      scopes: { type: 'string', default: LISTINGS_READ_SCOPE },
      'expires-in-days': { type: 'string' },
    },
  });
  const name = values.name?.trim();
  if (!name) throw new UsageError('--name is required');
  const scopes = parseScopes(values.scopes);
  const expiresAt = parseExpiry(values['expires-in-days']);

  return async (prisma) => {
    const { fullKey, record } = await createApiKey(prisma, { name, scopes, expiresAt });
    console.log(`Name:    ${record.name}`);
    console.log(`Prefix:  ${record.prefix}`);
    console.log(`Scopes:  ${record.scopes.join(', ')}`);
    console.log(`Expires: ${record.expiresAt?.toISOString() ?? 'never'}`);
    console.log(`Key:     ${fullKey}`);
    console.log('Store the key now. It cannot be shown again.');
  };
}

function revokeCommand(args: string[]): Command {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [prefix] = positionals;
  if (!prefix || positionals.length > 1) throw new UsageError('Exactly one key prefix is required');

  return async (prisma) => {
    if (!(await revokeApiKey(prisma, prefix))) {
      throw new Error(`No active key with prefix ${prefix}`);
    }
    console.log(`Revoked ${prefix}`);
  };
}

function listCommand(args: string[]): Command {
  parseArgs({ args });
  return async (prisma) => {
    const keys = await prisma.apiKey.findMany({ orderBy: { createdAt: 'asc' } });
    if (keys.length === 0) {
      console.log('No keys');
      return;
    }
    console.table(
      keys.map((key) => ({
        prefix: key.prefix,
        name: key.name,
        scopes: key.scopes.join(', '),
        state: key.revokedAt ? 'revoked' : isKeyUsable(key) ? 'active' : 'expired',
        expiresAt: key.expiresAt?.toISOString() ?? 'never',
        lastUsedAt: key.lastUsedAt?.toISOString() ?? 'never',
      })),
    );
  };
}

function parseCommand(argv: string[]): Command {
  const [name, ...rest] = argv;
  // pnpm forwards a literal "--" when it is typed before the arguments.
  const args = rest[0] === '--' ? rest.slice(1) : rest;
  switch (name) {
    case 'create':
      return createCommand(args);
    case 'revoke':
      return revokeCommand(args);
    case 'list':
      return listCommand(args);
    default:
      throw new UsageError('Unknown command');
  }
}

function isUsageError(err: unknown): boolean {
  if (err instanceof UsageError) return true;
  const code = err instanceof Error && 'code' in err ? err.code : undefined;
  return typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS');
}

try {
  const command = parseCommand(process.argv.slice(2));
  const prisma = createPrisma(loadConfig().databaseUrl);
  try {
    await command(prisma);
  } finally {
    await prisma.$disconnect();
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  if (isUsageError(err)) console.error(`\n${USAGE}`);
  process.exitCode = 1;
}
