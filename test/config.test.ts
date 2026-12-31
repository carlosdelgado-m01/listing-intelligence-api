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
});
