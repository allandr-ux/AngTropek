/**
 * Native Gemini API passthrough routes (/v1beta/*, /gemini/v1beta/*, /aistudio/v1beta/*)
 * for Google Gemini SDKs and DeepSeek Harness Gemini protocol mode.
 */

import { Hono, type Context } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import { formatLogKeyMask, recordRequestLog } from '../logger.js';
import {
  fetchWithQuotaFailoverDetailed,
  ProviderResolutionError,
  resolveProvider,
} from '../providers.js';

export function registerGeminiRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  const forwardGemini = async (
    c: Context,
    stripPrefix: string,
    explicitProvider?: ProviderId,
  ) => {
    const incomingUrl = new URL(c.req.url);
    const upstreamPath = incomingUrl.pathname.slice(stripPrefix.length) || '/';

    // Strip client gateway ?key= before forwarding upstream
    incomingUrl.searchParams.delete('key');
    const search = incomingUrl.searchParams.toString();

    let resolved;
    try {
      resolved = resolveProvider(getConfig(), { explicitProvider });
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json(
          { error: { type: err.code, message: err.message } },
          err.status,
        );
      }
      throw err;
    }

    const upstreamUrl = `${resolved.baseUrl}/v1beta${upstreamPath}${search ? `?${search}` : ''}`;

    const method = c.req.method;
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? await c.req.arrayBuffer() : undefined;
    const contentType = c.req.header('content-type');

    const startedAt = Date.now();
    const { response: upstreamRes, usedKey, failovers } =
      await fetchWithQuotaFailoverDetailed(resolved.apiKeys, (apiKey) => {
        const headers = new Headers();
        if (contentType) headers.set('content-type', contentType);
        headers.set('x-goog-api-key', apiKey);
        return {
          url: upstreamUrl,
          init: {
            method,
            headers,
            body,
          },
        };
      });

    recordRequestLog({
      protocol: 'gemini',
      method,
      path: c.req.path,
      provider: resolved.provider,
      keyMask: formatLogKeyMask(usedKey),
      requestedModel: upstreamPath.split('/').pop() || 'gemini',
      upstreamModel: upstreamPath.split('/').pop() || 'gemini',
      status: upstreamRes.status,
      durationMs: Date.now() - startedAt,
      failovers,
    });

    const resHeaders = new Headers(upstreamRes.headers);
    resHeaders.delete('content-encoding');
    resHeaders.delete('content-length');
    resHeaders.set('x-gateway-provider', resolved.provider);

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: resHeaders,
    });
  };

  app.all('/gemini/v1beta/*', (c) => forwardGemini(c, '/gemini/v1beta', 'gemini'));
  app.all('/gemini/models/*', (c) => forwardGemini(c, '/gemini', 'gemini'));
  app.all('/aistudio/v1beta/*', (c) =>
    forwardGemini(c, '/aistudio/v1beta', 'aistudio'),
  );
  app.all('/aistudio/models/*', (c) => forwardGemini(c, '/aistudio', 'aistudio'));
  app.all('/v1beta/*', (c) => forwardGemini(c, '/v1beta'));
  app.all('/models/*', (c) => forwardGemini(c, ''));
}
