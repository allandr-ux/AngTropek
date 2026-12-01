/**
 * Gateway authentication middleware.
 * Accepts the gateway key via Bearer token, x-api-key (Anthropic/Claude Desktop),
 * x-goog-api-key (Gemini SDKs), or ?key= query parameter, using constant-time comparison.
 */

import crypto from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import type { GatewayConfig } from './config.js';

function timingSafeMatch(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractClientKey(req: {
  header: (name: string) => string | undefined;
  query: (name: string) => string | undefined;
}): string | undefined {
  const authHeader = req.header('authorization');
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }

  const xApiKey = req.header('x-api-key');
  if (xApiKey) return xApiKey.trim();

  const xGoogApiKey = req.header('x-goog-api-key');
  if (xGoogApiKey) return xGoogApiKey.trim();

  const queryKey = req.query('key');
  if (queryKey) return queryKey.trim();

  return undefined;
}

export function createAuthMiddleware(getConfig: () => GatewayConfig): MiddlewareHandler {
  return async (c, next) => {
    const config = getConfig();

    if (config.gatewayKeys.length === 0) {
      return c.json(
        {
          error: {
            type: 'configuration_error',
            message: 'GATEWAY_API_KEY is not configured on the server.',
          },
        },
        500,
      );
    }

    const token = extractClientKey(c.req);
    const isValid =
      Boolean(token) &&
      config.gatewayKeys.some((expected) => timingSafeMatch(token!, expected));

    if (!isValid) {
      return c.json(
        {
          error: {
            type: 'authentication_error',
            message: 'Invalid or missing gateway API key.',
          },
        },
        401,
      );
    }

    await next();
  };
}
