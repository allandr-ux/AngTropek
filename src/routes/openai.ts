/**
 * OpenAI-compatible routes (/v1/chat/completions, /v1/embeddings)
 * forwarded to Google's official OpenAI-compatibility endpoint
 * for DeepSeek Harness (dsh), Cursor, Continue, Cline, etc.
 */

import { Hono, type Context } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import {
  callCodeAssistGenerate,
  unwrapCodeAssistStream,
} from '../geminiOAuth.js';
import {
  formatLogKeyMask,
  markKeyCooldown,
  recordRequestLog,
} from '../logger.js';
import {
  fetchWithQuotaFailoverDetailed,
  getAutoModelSequence,
  ProviderResolutionError,
  resolvePoolTargets,
  resolveProvider,
} from '../providers.js';
import {
  createGeminiToOpenAIStream,
  geminiToOpenAIResponse,
  openAIToGeminiRequest,
} from '../translators/openAIToGemini.js';

const ALLOWED_CHAT_FIELDS = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'temperature',
  'top_p',
  'max_tokens',
  'max_completion_tokens',
  'stop',
  'n',
  'tools',
  'tool_choice',
  'response_format',
  'reasoning_effort',
  'seed',
]);

const ALLOWED_EMBEDDING_FIELDS = new Set([
  'model',
  'input',
  'encoding_format',
  'dimensions',
]);

function sanitizeOpenAIBody(
  body: Record<string, unknown>,
  subpath: string,
  modelName: string,
): Record<string, unknown> {
  const allowed =
    subpath === 'embeddings' ? ALLOWED_EMBEDDING_FIELDS : ALLOWED_CHAT_FIELDS;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (allowed.has(key) && value !== undefined) {
      cleaned[key] = value;
    }
  }
  cleaned.model = modelName;
  return cleaned;
}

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

    const config = getConfig();
    let resolved;
    try {
      resolved = resolveProvider(config, {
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

    const candidateModels = resolved.isAuto
      ? getAutoModelSequence(config.freeTierFallbackModels)
      : [resolved.upstreamModel];

    const poolTargets = resolvePoolTargets(config, resolved);
    const upstreamUrl = `${resolved.baseUrl}/v1beta/openai/${upstreamSubpath}`;
    const startedAt = Date.now();
    let upstreamRes: Response | undefined;
    let usedProvider: ProviderId = resolved.provider;
    let usedModel = resolved.upstreamModel;
    let usedKey = '';
    let usedOAuth = false;
    let totalFailovers = 0;

    outer: for (const pool of poolTargets) {
      usedProvider = pool.provider;
      for (const modelName of candidateModels) {
        usedModel = modelName;

        // 1. Try Gemini CLI OAuth accounts for chat/completions
        if (upstreamSubpath === 'chat/completions' && pool.oauthAccounts.length > 0) {
          const geminiReq = openAIToGeminiRequest(body);
          const isStream = Boolean(body.stream);
          for (const account of pool.oauthAccounts) {
            const oauthRes = await callCodeAssistGenerate(
              account,
              modelName,
              geminiReq,
              isStream,
            );
            upstreamRes = oauthRes;
            usedKey = `oauth:${account.label}`;
            usedOAuth = true;

            if (oauthRes.status === 429) {
              markKeyCooldown(`oauth:${account.id}`);
              totalFailovers += 1;
              await oauthRes.body?.cancel().catch(() => undefined);
              continue;
            }
            if (oauthRes.status !== 404) {
              break outer;
            }
          }
        }

        // 2. Try API key pool (generativelanguage.googleapis.com/v1beta/openai)
        if (pool.apiKeys.length > 0) {
          const serializedBody = JSON.stringify(
            sanitizeOpenAIBody(body, upstreamSubpath, modelName),
          );
          const result = await fetchWithQuotaFailoverDetailed(
            pool.apiKeys,
            (apiKey) => ({
              url: upstreamUrl,
              init: {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${apiKey}`,
                },
                body: serializedBody,
              },
            }),
          );
          upstreamRes = result.response;
          usedKey = formatLogKeyMask(result.usedKey);
          usedOAuth = false;
          totalFailovers += result.failovers;

          if (upstreamRes.status !== 429 && upstreamRes.status !== 404) {
            break outer;
          }
        }
      }
    }

    const finalRes = upstreamRes!;

    recordRequestLog({
      protocol: 'openai',
      method: 'POST',
      path: c.req.path,
      provider: usedProvider,
      keyMask: usedKey || 'none',
      requestedModel: rawModel,
      upstreamModel: usedModel,
      status: finalRes.status,
      durationMs: Date.now() - startedAt,
      failovers: totalFailovers,
    });

    if (usedOAuth && finalRes.ok) {
      if (Boolean(body.stream) && finalRes.body) {
        const stream = createGeminiToOpenAIStream(
          unwrapCodeAssistStream(finalRes.body),
          rawModel,
        );
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            'x-gateway-provider': usedProvider,
            'x-gateway-model': usedModel,
          },
        });
      }
      const rawJson = (await finalRes.json()) as { response?: unknown };
      const inner = (rawJson.response ?? rawJson) as Parameters<
        typeof geminiToOpenAIResponse
      >[0];
      return c.json(geminiToOpenAIResponse(inner, rawModel), 200, {
        'x-gateway-provider': usedProvider,
        'x-gateway-model': usedModel,
      });
    }

    const headers = new Headers(finalRes.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    headers.set('x-gateway-provider', usedProvider);
    headers.set('x-gateway-model', usedModel);

    return new Response(finalRes.body, {
      status: finalRes.status,
      headers,
    });
  };

  app.post('/v1/chat/completions', (c) => forwardOpenAI(c, 'chat/completions'));
  app.post('/chat/completions', (c) => forwardOpenAI(c, 'chat/completions'));
  app.post('/gemini/v1/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'gemini'),
  );
  app.post('/gemini/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'gemini'),
  );
  app.post('/aistudio/v1/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'aistudio'),
  );
  app.post('/aistudio/chat/completions', (c) =>
    forwardOpenAI(c, 'chat/completions', 'aistudio'),
  );

  app.post('/v1/embeddings', (c) => forwardOpenAI(c, 'embeddings'));
  app.post('/embeddings', (c) => forwardOpenAI(c, 'embeddings'));
  app.post('/gemini/v1/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'gemini'),
  );
  app.post('/gemini/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'gemini'),
  );
  app.post('/aistudio/v1/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'aistudio'),
  );
  app.post('/aistudio/embeddings', (c) =>
    forwardOpenAI(c, 'embeddings', 'aistudio'),
  );
}
