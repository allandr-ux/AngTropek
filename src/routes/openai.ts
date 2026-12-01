/**
 * OpenAI-compatible routes (/v1/chat/completions, /v1/embeddings)
 * forwarded to Google's official OpenAI-compatibility endpoint
 * for DeepSeek Harness (dsh), Cursor, Continue, Cline, etc.
 */

import { Hono, type Context } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import { formatLogKeyMask, recordRequestLog } from '../logger.js';
import {
  fetchWithQuotaFailoverDetailed,
  ProviderResolutionError,
  resolveProvider,
} from '../providers.js';

export function registerOpenAIRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  const forwardOpenAI = async (
    c: Context,
    upstreamSubpath: string,
    explicitProvider?: ProviderId,
  ) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(
        { error: { type: 'invalid_request_error', message: 'Invalid JSON body.' } },
        400,
      );
    }

    const rawModel = typeof body.model === 'string' ? body.model : '';
    if (!rawModel) {
      return c.json(
        { error: { type: 'invalid_request_error', message: 'Missing "model" field.' } },
        400,
      );
    }

    let resolved;
    try {
      resolved = resolveProvider(getConfig(), {
        explicitProvider,
        model: rawModel,
      });
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json(
          { error: { type: err.code, message: err.message } },
          err.status,
        );
      }
      throw err;
    }

    const rewrittenBody = {
      ...body,
      model: resolved.upstreamModel,
    };

    const upstreamUrl = `${resolved.baseUrl}/v1beta/openai/${upstreamSubpath}`;
    const serializedBody = JSON.stringify(rewrittenBody);
    const startedAt = Date.now();
    const { response: upstreamRes, usedKey, failovers } =
      await fetchWithQuotaFailoverDetailed(resolved.apiKeys, (apiKey) => ({
        url: upstreamUrl,
        init: {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: serializedBody,
        },
      }));

    recordRequestLog({
      protocol: 'openai',
      method: 'POST',
      path: c.req.path,
      provider: resolved.provider,
      keyMask: formatLogKeyMask(usedKey),
      requestedModel: rawModel,
      upstreamModel: resolved.upstreamModel,
      status: upstreamRes.status,
      durationMs: Date.now() - startedAt,
      failovers,
    });

    const headers = new Headers(upstreamRes.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    headers.set('x-gateway-provider', resolved.provider);

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers,
    });
  };

  app.post('/v1/chat/completions', (c) => forwardOpenAI(c, 'chat/completions'));
  app.post('/gemini/v1/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'gemini'),
  );
  app.post('/aistudio/v1/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'aistudio'),
  );

  app.post('/v1/embeddings', (c) => forwardOpenAI(c, 'embeddings'));
  app.post('/gemini/v1/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'gemini'),
  );
  app.post('/aistudio/v1/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'aistudio'),
  );
}
