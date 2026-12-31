import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('has local defaults', () => {
    expect(loadConfig({})).toMatchObject({ nodeEnv: 'development', port: 3000 });
  });

  it('rejects invalid values', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
  });

  it('requires service urls in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL/);
  });

  it('flags the default cursor secret and refuses it in production', () => {
    expect(loadConfig({}).cursorSecretIsDefault).toBe(true);
    expect(loadConfig({ CURSOR_SECRET: 'a-long-enough-secret' }).cursorSecretIsDefault).toBe(false);
    expect(() =>
      loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'x', REDIS_URL: 'x' }),
    ).toThrow(/CURSOR_SECRET/);
  });

  describe('public cursor secrets', () => {
    const load = (secret: string, nodeEnv = 'production') =>
      loadConfig({
        NODE_ENV: nodeEnv, DATABASE_URL: 'x', REDIS_URL: 'x', CURSOR_SECRET: secret,
      });
    const example = /^CURSOR_SECRET=(.+)$/m.exec(readFileSync('.env.example', 'utf8'))?.[1] ?? '';

    it.each([
      'local-development-cursor-secret', 'local-demo-cursor-secret-change-me', example,
    ])('refuses %j in production only', (secret) => {
      expect(() => load(secret)).toThrow(/CURSOR_SECRET/);
      expect(load(secret, 'development').cursorSecret).toBe(secret);
    });

    it('refuses the default itself and accepts a private value', () => {
      expect(() => load(loadConfig({}).cursorSecret)).toThrow(/CURSOR_SECRET/);
      expect(load('0f'.repeat(32)).cursorSecret).toBe('0f'.repeat(32));
    });
  });

  it.each([
    [undefined, false],
    ['', false],
    ['0', false],
    ['2', 2],
    ['10.0.0.1, 2001:db8::1', ['10.0.0.1', '2001:db8::1']],
  ])('reads TRUST_PROXY %j', (value, expected) => {
    expect(loadConfig(value === undefined ? {} : { TRUST_PROXY: value }).trustProxy).toEqual(expected);
  });

  it.each(['true', '*', '-1', '1.5', '999', 'proxy.local', '10.0.0.1,', '0.0.0.0/0'])(
    'rejects TRUST_PROXY %j',
    (value) => {
      expect(() => loadConfig({ TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
    },
  );
});
