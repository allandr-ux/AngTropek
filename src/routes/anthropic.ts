/**
 * Anthropic Messages API routes (/v1/messages, /gemini/v1/messages, /aistudio/v1/messages)
 * translated to Google Gemini / AI Studio backends.
 */

import { Hono, type Context } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import { formatLogKeyMask, recordRequestLog } from '../logger.js';
import {
  fetchWithQuotaFailover,
  fetchWithQuotaFailoverDetailed,
  getAutoModelSequence,
  ProviderResolutionError,
  resolveProvider,
} from '../providers.js';
import {
  anthropicToGeminiRequest,
  createGeminiToAnthropicStream,
  geminiToAnthropicResponse,
  type AnthropicMessagesRequest,
} from '../translators/anthropicToGemini.js';

export function registerAnthropicRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  const handleMessages = async (
    c: Context,
    explicitProvider?: ProviderId,
  ) => {
    let body: AnthropicMessagesRequest;
    try {
      body = (await c.req.json()) as AnthropicMessagesRequest;
    } catch {
      return c.json(
        { error: { type: 'invalid_request_error', message: 'Invalid JSON body.' } },
        400,
      );
    }

    if (!body.model || !Array.isArray(body.messages)) {
      return c.json(
        {
          error: {
            type: 'invalid_request_error',
            message: 'Request must include "model" and "messages".',
          },
        },
        400,
      );
    }

    const config = getConfig();
    let resolved;
    try {
      resolved = resolveProvider(config, {
        explicitProvider,
        model: body.model,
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

    const isStream = Boolean(body.stream);
    const action = isStream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const geminiPayload = JSON.stringify(anthropicToGeminiRequest(body));

    // Cycle through fallback models when `auto` or a Claude Desktop alias is used
    const candidateModels = resolved.isAuto
      ? getAutoModelSequence(config.freeTierFallbackModels)
      : resolved.isClaudeAlias
        ? Array.from(new Set([resolved.upstreamModel, ...config.freeTierFallbackModels]))
        : [resolved.upstreamModel];

    let upstreamRes: Response | undefined;
    let usedModel = resolved.upstreamModel;
    let usedKey = '';
    let totalFailovers = 0;
    const startedAt = Date.now();

    for (const modelName of candidateModels) {
      usedModel = modelName;
      const upstreamUrl = `${resolved.baseUrl}/v1beta/models/${encodeURIComponent(modelName)}:${action}`;
      const result = await fetchWithQuotaFailoverDetailed(resolved.apiKeys, (apiKey) => ({
        url: upstreamUrl,
        init: {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: geminiPayload,
        },
      }));
      upstreamRes = result.response;
      usedKey = result.usedKey;
      totalFailovers += result.failovers;

      if (upstreamRes.status !== 429 && upstreamRes.status !== 404) {
        break;
      }
    }

    recordRequestLog({
      protocol: 'anthropic',
      method: 'POST',
      path: c.req.path,
      provider: resolved.provider,
      keyMask: formatLogKeyMask(usedKey),
      requestedModel: body.model,
      upstreamModel: usedModel,
      status: upstreamRes?.status ?? 502,
      durationMs: Date.now() - startedAt,
      failovers: totalFailovers,
    });

    if (!upstreamRes || !upstreamRes.ok) {
      const status = upstreamRes?.status ?? 502;
      const errText = upstreamRes ? await upstreamRes.text() : 'No upstream response';
      return c.json(
        {
          error: {
            type: 'api_error',
            message: `Upstream ${resolved.provider} error (${status}): ${errText}`,
          },
        },
        status as 400 | 401 | 403 | 404 | 429 | 500 | 502 | 503,
      );
    }

    if (isStream && upstreamRes.body) {
      const anthropicStream = createGeminiToAnthropicStream(
        upstreamRes.body,
        body.model,
      );
      return new Response(anthropicStream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-gateway-provider': resolved.provider,
          'x-gateway-model': usedModel,
        },
      });
    }

    const geminiJson = await upstreamRes.json();
    const anthropicJson = geminiToAnthropicResponse(geminiJson, body.model);
    return c.json(anthropicJson, 200, {
      'x-gateway-provider': resolved.provider,
      'x-gateway-model': usedModel,
    });
  };

  // Approximate token count endpoint for Anthropic SDKs / Claude Desktop
  const handleCountTokens = async (
    c: Context,
    explicitProvider?: ProviderId,
  ) => {
    let body: AnthropicMessagesRequest;
    try {
      body = (await c.req.json()) as AnthropicMessagesRequest;
    } catch {
      return c.json(
        { error: { type: 'invalid_request_error', message: 'Invalid JSON body.' } },
        400,
      );
    }

    try {
      const resolved = resolveProvider(getConfig(), {
        explicitProvider,
        model: body.model,
      });
      const geminiPayload = anthropicToGeminiRequest(body);
      const upstreamUrl = `${resolved.baseUrl}/v1beta/models/${encodeURIComponent(resolved.upstreamModel)}:countTokens`;
      const res = await fetchWithQuotaFailover(resolved.apiKeys, (apiKey) => ({
        url: upstreamUrl,
        init: {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: geminiPayload.contents,
            ...(geminiPayload.systemInstruction
              ? { systemInstruction: geminiPayload.systemInstruction }
              : {}),
          }),
        },
      }));

      if (res.ok) {
        const data = (await res.json()) as { totalTokens?: number };
        return c.json({ input_tokens: data.totalTokens ?? 0 });
      }
    } catch {
      // Fall back to rough character-based estimate if upstream countTokens fails
    }

    const approxChars = JSON.stringify(body.messages ?? []).length;
    return c.json({ input_tokens: Math.ceil(approxChars / 4) });
  };

  app.post('/v1/messages', (c) => handleMessages(c));
  app.post('/messages', (c) => handleMessages(c));
  app.post('/gemini/v1/messages', (c) => handleMessages(c, 'gemini'));
  app.post('/gemini/messages', (c) => handleMessages(c, 'gemini'));
  app.post('/aistudio/v1/messages', (c) => handleMessages(c, 'aistudio'));
  app.post('/aistudio/messages', (c) => handleMessages(c, 'aistudio'));

  app.post('/v1/messages/count_tokens', (c) => handleCountTokens(c));
  app.post('/gemini/v1/messages/count_tokens', (c) => handleCountTokens(c, 'gemini'));
  app.post('/aistudio/v1/messages/count_tokens', (c) => handleCountTokens(c, 'aistudio'));
}
