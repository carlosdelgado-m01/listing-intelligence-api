import { createHash, randomBytes } from 'node:crypto';

export const LISTINGS_READ_SCOPE = 'listings:read';
export const KNOWN_SCOPES: readonly string[] = [LISTINGS_READ_SCOPE];

export const LAST_USED_THROTTLE_MS = 60_000;

/** lia_ plus 8 hex characters, a dot, then 32 random bytes as base64url. */
const KEY_PATTERN = /^(lia_[0-9a-f]{8})\.([A-Za-z0-9_-]{43})$/;

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

/** The part of the Prisma client this module needs. */
export interface ApiKeyStore {
  apiKey: {
    create(args: {
      data: {
        name: string;
        prefix: string;
        keyHash: string;
        scopes: string[];
        expiresAt: Date | null;
      };
    }): Promise<ApiKeyRecord>;
    findUnique(args: { where: { keyHash: string } }): Promise<ApiKeyRecord | null>;
    updateMany(args: {
      where: {
        id?: string;
        prefix?: string;
        revokedAt?: null;
        OR?: ({ lastUsedAt: null } | { lastUsedAt: { lt: Date } })[];
      };
      data: { revokedAt?: Date; lastUsedAt?: Date };
    }): Promise<{ count: number }>;
  };
}

export interface GeneratedKey {
  fullKey: string;
  prefix: string;
  keyHash: string;
}

export function hashKey(fullKey: string): string {
  return createHash('sha256').update(fullKey).digest('hex');
}

export function generateKey(): GeneratedKey {
  const prefix = `lia_${randomBytes(4).toString('hex')}`;
  const fullKey = `${prefix}.${randomBytes(32).toString('base64url')}`;
  return { fullKey, prefix, keyHash: hashKey(fullKey) };
}

export function parseKey(value: string): { prefix: string; secret: string } | null {
  const match = KEY_PATTERN.exec(value);
  if (!match?.[1] || !match[2]) return null;
  return { prefix: match[1], secret: match[2] };
}

export function isKeyUsable(
  key: Pick<ApiKeyRecord, 'expiresAt' | 'revokedAt'>,
  now: Date = new Date(),
): boolean {
  if (key.revokedAt !== null) return false;
  return key.expiresAt === null || key.expiresAt.getTime() > now.getTime();
}

export function hasScope(key: Pick<ApiKeyRecord, 'scopes'>, scope: string): boolean {
  return key.scopes.includes(scope);
}

export async function createApiKey(
  store: ApiKeyStore,
  input: { name: string; scopes?: string[]; expiresAt?: Date | null },
): Promise<{ fullKey: string; record: ApiKeyRecord }> {
  const { fullKey, prefix, keyHash } = generateKey();
  const record = await store.apiKey.create({
    data: {
      name: input.name,
      prefix,
      keyHash,
      scopes: input.scopes ?? [LISTINGS_READ_SCOPE],
      expiresAt: input.expiresAt ?? null,
    },
  });
  return { fullKey, record };
}

/** Returns null for malformed, unknown, revoked and expired keys alike. */
export async function verifyApiKey(
  store: ApiKeyStore,
  presented: string,
  now: Date = new Date(),
): Promise<ApiKeyRecord | null> {
  if (parseKey(presented) === null) return null;
  const record = await store.apiKey.findUnique({ where: { keyHash: hashKey(presented) } });
  return record !== null && isKeyUsable(record, now) ? record : null;
}

/** Returns false when the prefix is unknown or the key was already revoked. */
export async function revokeApiKey(
  store: ApiKeyStore,
  prefix: string,
  now: Date = new Date(),
): Promise<boolean> {
  const { count } = await store.apiKey.updateMany({
    where: { prefix, revokedAt: null },
    data: { revokedAt: now },
  });
  return count > 0;
}

export function shouldTouchLastUsed(
  key: Pick<ApiKeyRecord, 'lastUsedAt'>,
  now: Date = new Date(),
): boolean {
  return key.lastUsedAt === null || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS;
}

/** The throttle is repeated in the query so concurrent requests write once. */
export async function touchLastUsed(
  store: ApiKeyStore,
  id: string,
  now: Date = new Date(),
): Promise<void> {
  const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
  await store.apiKey.updateMany({
    where: { id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }] },
    data: { lastUsedAt: now },
  });
}
