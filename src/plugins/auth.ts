import type { FastifyPluginAsync } from 'fastify';
import {
  hasScope,
  LISTINGS_READ_SCOPE,
  shouldTouchLastUsed,
  touchLastUsed,
  verifyApiKey,
  type ApiKeyStore,
} from '../auth/apiKey.js';
import { errorBody } from '../errors.js';

export interface AuthenticatedKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set on every request that passed the auth plugin, null elsewhere. */
    apiKey: AuthenticatedKey | null;
  }
}

export interface AuthPluginOptions {
  prisma: ApiKeyStore;
  scope?: string;
}

function bearerToken(header: string | undefined): string | null {
  return /^Bearer +(\S+)$/i.exec(header ?? '')?.[1] ?? null;
}

const plugin: FastifyPluginAsync<AuthPluginOptions> = async (app, options) => {
  const { prisma, scope = LISTINGS_READ_SCOPE } = options;

  app.decorateRequest('apiKey', null);

  // onRequest runs before validation, so a bad key never learns about parameters.
  app.addHook('onRequest', async (request, reply) => {
    const token = bearerToken(request.headers.authorization);
    const key = token === null ? null : await verifyApiKey(prisma, token);

    if (key === null) {
      return reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send(errorBody('unauthorized', 'Invalid or missing API key'));
    }

    if (shouldTouchLastUsed(key)) {
      // Not awaited on purpose: usage tracking must not delay or fail a request.
      touchLastUsed(prisma, key.id).catch((err: unknown) => {
        request.log.warn({ err, keyPrefix: key.prefix }, 'could not update lastUsedAt');
      });
    }

    if (!hasScope(key, scope)) {
      return reply.code(403).send(errorBody('forbidden', `Missing required scope: ${scope}`));
    }

    request.apiKey = {
      id: key.id,
      name: key.name,
      prefix: key.prefix,
      scopes: key.scopes,
    };
  });
};

/**
 * Applies to the scope that registers it, so every route registered next to it
 * is protected. The symbol turns off Fastify encapsulation for this plugin only.
 */
export const authPlugin = Object.assign(plugin, {
  [Symbol.for('skip-override')]: true,
});
