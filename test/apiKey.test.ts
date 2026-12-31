import { describe, expect, it } from 'vitest';
import {
  createApiKey,
  generateKey,
  hashKey,
  hasScope,
  isKeyUsable,
  parseKey,
  revokeApiKey,
  shouldTouchLastUsed,
  touchLastUsed,
  verifyApiKey,
} from '../src/auth/apiKey.js';
import { createFakeStore } from './fakeStore.js';

const now = new Date('2026-01-01T00:00:00Z');
const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);

describe('key format', () => {
  it('generates parseable, unique keys with a 256 bit secret', () => {
    const a = generateKey();
    const b = generateKey();
    const parsed = parseKey(a.fullKey);
    expect(parsed?.prefix).toBe(a.prefix);
    expect(a.prefix).toMatch(/^lia_.{8}$/);
    expect(Buffer.from(parsed?.secret ?? '', 'base64url')).toHaveLength(32);
    expect(a.fullKey).not.toBe(b.fullKey);
  });

  it('hashes the full key with SHA-256', () => {
    expect(hashKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it.each(['', 'lia_', 'lia_0123abcd', 'lia_0123abcd.short', `xxx_0123abcd.${'a'.repeat(43)}`,
    `lia_0123abcd.${'a'.repeat(44)}`, `lia_0123abcd.${'a'.repeat(43)}\n`])(
    'rejects malformed key %j',
    (value) => {
      expect(parseKey(value)).toBeNull();
    },
  );
});

describe('isKeyUsable', () => {
  it('handles expiry and revocation', () => {
    expect(isKeyUsable({ expiresAt: null, revokedAt: null }, now)).toBe(true);
    expect(isKeyUsable({ expiresAt: at(1), revokedAt: null }, now)).toBe(true);
    expect(isKeyUsable({ expiresAt: now, revokedAt: null }, now)).toBe(false);
    expect(isKeyUsable({ expiresAt: null, revokedAt: at(-1) }, now)).toBe(false);
  });
});

describe('key lifecycle', () => {
  it('creates a verifiable key without storing the secret', async () => {
    const store = createFakeStore();
    const { fullKey, record } = await createApiKey(store, { name: 'demo' });
    expect(JSON.stringify(store.rows)).not.toContain(parseKey(fullKey)?.secret);
    expect(record.keyHash).toBe(hashKey(fullKey));
    expect(hasScope(record, 'listings:read')).toBe(true);
    expect(hasScope(record, 'listings:write')).toBe(false);
    expect((await verifyApiKey(store, fullKey))?.id).toBe(record.id);
  });

  it('rejects an unknown key and a known prefix with the wrong secret', async () => {
    const store = createFakeStore();
    const { record } = await createApiKey(store, { name: 'demo' });
    const other = generateKey();
    expect(await verifyApiKey(store, other.fullKey)).toBeNull();
    const mixed = `${record.prefix}.${parseKey(other.fullKey)?.secret}`;
    expect(await verifyApiKey(store, mixed)).toBeNull();
  });

  it('rejects a key once it expires', async () => {
    const store = createFakeStore();
    const { fullKey } = await createApiKey(store, { name: 'demo', expiresAt: at(1000) });
    expect(await verifyApiKey(store, fullKey, now)).not.toBeNull();
    expect(await verifyApiKey(store, fullKey, at(1000))).toBeNull();
  });

  it('revokes once and only the matching key', async () => {
    const store = createFakeStore();
    const first = await createApiKey(store, { name: 'first' });
    const second = await createApiKey(store, { name: 'second' });
    expect(await revokeApiKey(store, first.record.prefix)).toBe(true);
    expect(await revokeApiKey(store, first.record.prefix)).toBe(false);
    expect(await verifyApiKey(store, first.fullKey)).toBeNull();
    expect(await verifyApiKey(store, second.fullKey)).not.toBeNull();
  });
});

describe('lastUsedAt throttle', () => {
  it('allows a write only when older than 60 seconds', () => {
    expect(shouldTouchLastUsed({ lastUsedAt: null }, now)).toBe(true);
    expect(shouldTouchLastUsed({ lastUsedAt: at(-60_000) }, now)).toBe(false);
    expect(shouldTouchLastUsed({ lastUsedAt: at(-60_001) }, now)).toBe(true);
  });

  it('repeats the throttle in the query', async () => {
    const store = createFakeStore();
    const { record } = await createApiKey(store, { name: 'demo' });
    await touchLastUsed(store, record.id, now);
    await touchLastUsed(store, record.id, at(30_000));
    expect(store.rows[0]?.lastUsedAt).toEqual(now);
    await touchLastUsed(store, record.id, at(60_001));
    expect(store.rows[0]?.lastUsedAt).toEqual(at(60_001));
  });
});
