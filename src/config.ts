import { existsSync } from 'node:fs';
import { z } from 'zod';
import { parseTrustProxy, type TrustProxy } from './net.js';

const LOCAL_DATABASE_URL =
  'postgresql://listing:listing@localhost:5432/listing_intelligence?schema=public';
const LOCAL_REDIS_URL = 'redis://localhost:6379';
const LOCAL_CURSOR_SECRET = 'local-development-cursor-secret';

/** Published in this repository, so anyone could sign cursors with them. */
const PUBLIC_CURSOR_SECRETS: readonly string[] = [
  LOCAL_CURSOR_SECRET,
  'replace-with-a-long-random-value',
  'local-demo-cursor-secret-change-me',
];

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().min(1).optional(),
    REDIS_URL: z.string().min(1).optional(),
    CURSOR_SECRET: z.string().min(16).optional(),
    CURSOR_MAX_PAGES: z.coerce.number().int().min(1).max(1000).default(10),
    RATE_LIMIT_KEY_PER_MIN: z.coerce.number().int().min(1).default(180),
    RATE_LIMIT_IP_PER_MIN: z.coerce.number().int().min(1).default(300),
    TRUST_PROXY: z
      .string()
      .default('')
      .transform((value, ctx): TrustProxy => {
        try {
          return parseTrustProxy(value);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // Local defaults must never be used silently in production.
    for (const name of ['DATABASE_URL', 'REDIS_URL', 'CURSOR_SECRET'] as const) {
      if (env[name] === undefined) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'Required in production' });
      }
    }
    if (env.CURSOR_SECRET !== undefined && PUBLIC_CURSOR_SECRETS.includes(env.CURSOR_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['CURSOR_SECRET'],
        message: 'This value is public, generate one with: openssl rand -hex 32',
      });
    }
  });

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  redisUrl: string;
  cursorSecret: string;
  /** True when CURSOR_SECRET is unset and the public local default is in use. */
  cursorSecretIsDefault: boolean;
  cursorMaxPages: number;
  rateLimitKeyPerMin: number;
  rateLimitIpPerMin: number;
  trustProxy: TrustProxy;
}

/** Reads .env when present. Variables that are already set take precedence. */
function processEnv(): NodeJS.ProcessEnv {
  if (existsSync('.env')) process.loadEnvFile('.env');
  return process.env;
}

export function loadConfig(env: NodeJS.ProcessEnv = processEnv()): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  const parsed = result.data;
  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl: parsed.DATABASE_URL ?? LOCAL_DATABASE_URL,
    redisUrl: parsed.REDIS_URL ?? LOCAL_REDIS_URL,
    cursorSecret: parsed.CURSOR_SECRET ?? LOCAL_CURSOR_SECRET,
    cursorSecretIsDefault: parsed.CURSOR_SECRET === undefined,
    cursorMaxPages: parsed.CURSOR_MAX_PAGES,
    rateLimitKeyPerMin: parsed.RATE_LIMIT_KEY_PER_MIN,
    rateLimitIpPerMin: parsed.RATE_LIMIT_IP_PER_MIN,
    trustProxy: parsed.TRUST_PROXY,
  };
}
