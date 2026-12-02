import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import type { GatewayConfig } from '../src/config.js';
import { clearCooldowns, clearRequestLogs, getRequestLogs } from '../src/logger.js';
import {
  completeGeminiOAuthFlow,
  importGeminiCliCredsFromFile,
  startGeminiOAuthFlow,
} from '../src/geminiOAuth.js';
import { resolveProvider, resetAutoCycleCursor, ProviderResolutionError } from '../src/providers.js';
import { clearModelsCache } from '../src/routes/models.js';
import { addProviderKey, readStoredConfig, removeProviderKey, toggleProviderKey } from '../src/store.js';
import {
  anthropicToGeminiRequest,
  createGeminiToAnthropicStream,
  geminiToAnthropicResponse,
  sanitizeSchemaForGemini,
} from '../src/translators/anthropicToGemini.js';

function makeConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    gatewayKeys: ['gw-test-secret'],
    geminiApiKeys: ['gemini-key-123'],
    aistudioApiKeys: ['aistudio-key-456'],
    geminiOAuthAccounts: [],
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiModels: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    aistudioModels: ['gemini-3.5-flash-lite'],
    geminiModelsOverride: true,
    aistudioModelsOverride: true,
    claudeOpusModel: 'gemini-3.8-flash',
    claudeSonnetModel: 'gemini-3.5-flash-lite',
    claudeHaikuModel: 'gemini-2.5-flash-lite',
    freeTierFallbackModels: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite'],
    port: 3000,
    ...overrides,
  };
}

test('health endpoint is unauthenticated and reports configured providers', async () => {
  const app = createApp(() => makeConfig({ aistudioApiKeys: [] }));
  const res = await app.request('/health');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    status: 'ok',
    providers: { gemini: true, aistudio: false },
  });
});

test('auth middleware rejects invalid keys and accepts Bearer, x-api-key, x-goog-api-key, and ?key=', async () => {
  const app = createApp(() => makeConfig());

  const unauth = await app.request('/v1/models');
  assert.equal(unauth.status, 401);

  const bad = await app.request('/v1/models', {
    headers: { authorization: 'Bearer wrong' },
  });
  assert.equal(bad.status, 401);

  const bearer = await app.request('/v1/models', {
    headers: { authorization: 'Bearer gw-test-secret' },
  });
  assert.equal(bearer.status, 200);

  const xApiKey = await app.request('/v1/models', {
    headers: { 'x-api-key': 'gw-test-secret' },
  });
  assert.equal(xApiKey.status, 200);

  const xGoogKey = await app.request('/v1/models', {
    headers: { 'x-goog-api-key': 'gw-test-secret' },
  });
  assert.equal(xGoogKey.status, 200);

  const queryKey = await app.request('/v1/models?key=gw-test-secret');
  assert.equal(queryKey.status, 200);
});

test('models endpoint separates gemini and aistudio quotas', async () => {
  const app = createApp(() => makeConfig());

  const allRes = await app.request('/v1/models', {
    headers: { authorization: 'Bearer gw-test-secret' },
  });
  const allJson = (await allRes.json()) as { data: Array<{ id: string }> };
  assert.deepEqual(
    allJson.data.map((m) => m.id),
    [
      'gemini/auto',
      'aistudio/auto',
      'gemini/gemini-3.5-flash-lite',
      'gemini/gemini-3.8-flash',
      'aistudio/gemini-3.5-flash-lite',
    ],
  );

  const aistudioRes = await app.request('/aistudio/v1/models', {
    headers: { authorization: 'Bearer gw-test-secret' },
  });
  const aistudioJson = (await aistudioRes.json()) as { data: Array<{ id: string }> };
  assert.deepEqual(
    aistudioJson.data.map((m) => m.id),
    ['auto', 'gemini-3.5-flash-lite'],
  );
});

test('resolveProvider enforces strict quota separation and rejects mismatches', () => {
  const cfg = makeConfig();

  const g = resolveProvider(cfg, { model: 'gemini/gemini-2.5-pro' });
  assert.equal(g.provider, 'gemini');
  assert.deepEqual(g.apiKeys, ['gemini-key-123']);
  assert.equal(g.upstreamModel, 'gemini-2.5-pro');

  const a = resolveProvider(cfg, { model: 'aistudio/gemini-2.5-flash' });
  assert.equal(a.provider, 'aistudio');
  assert.deepEqual(a.apiKeys, ['aistudio-key-456']);
  assert.equal(a.upstreamModel, 'gemini-2.5-flash');

  assert.throws(
    () =>
      resolveProvider(cfg, {
        explicitProvider: 'gemini',
        model: 'aistudio/gemini-2.5-flash',
      }),
    ProviderResolutionError,
  );
});

test('sanitizeSchemaForGemini strips unsupported JSON Schema fields', () => {
  const cleaned = sanitizeSchemaForGemini({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      city: { type: ['string', 'null'], default: 'NYC' },
    },
    required: ['city'],
  });

  assert.deepEqual(cleaned, {
    type: 'object',
    properties: {
      city: { type: 'string' },
    },
    required: ['city'],
  });
});

test('anthropicToGeminiRequest converts system, tools, tool_use, and tool_result', () => {
  const geminiReq = anthropicToGeminiRequest({
    model: 'aistudio/gemini-2.5-flash',
    system: 'Be concise.',
    max_tokens: 1024,
    tools: [
      {
        name: 'get_weather',
        description: 'Get weather',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { type: 'string' } },
        },
      },
    ],
    messages: [
      { role: 'user', content: 'Weather in Tokyo?' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'get_weather',
            input: { city: 'Tokyo' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: '22C sunny',
          },
        ],
      },
    ],
  });

  assert.deepEqual(geminiReq.systemInstruction, { parts: [{ text: 'Be concise.' }] });
  const contents = geminiReq.contents as Array<{ role: string; parts: unknown[] }>;
  assert.equal(contents.length, 3);
  assert.deepEqual(contents[1], {
    role: 'model',
    parts: [
      {
        functionCall: { name: 'get_weather', args: { city: 'Tokyo' } },
        thoughtSignature: 'skip_thought_signature_validator',
      },
    ],
  });
  assert.deepEqual(contents[2], {
    role: 'user',
    parts: [
      {
        functionResponse: {
          name: 'get_weather',
          response: { content: '22C sunny' },
        },
      },
    ],
  });

  const clampedReq = anthropicToGeminiRequest({
    model: 'claude-sonnet-4-5',
    thinking: { type: 'enabled', budget_tokens: 31999 },
    messages: [{ role: 'user', content: 'think' }],
  });
  assert.deepEqual(
    (clampedReq.generationConfig as { thinkingConfig: { thinkingBudget: number } })
      .thinkingConfig.thinkingBudget,
    24576,
  );
});

test('geminiToAnthropicResponse translates text and tool calls', () => {
  const res = geminiToAnthropicResponse(
    {
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: 'Let me check.' },
              { functionCall: { name: 'get_weather', args: { city: 'Tokyo' } } },
            ],
          },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    },
    'aistudio/gemini-2.5-flash',
  );

  assert.equal(res.stop_reason, 'tool_use');
  const content = res.content as Array<{ type: string; name?: string }>;
  assert.equal(content[0].type, 'thinking');
  assert.equal(content[1].type, 'tool_use');
  assert.equal(content[1].name, 'get_weather');
});

test('preserves Gemini thoughtSignature across tool_use round-trip', () => {
  const anthropicRes = geminiToAnthropicResponse(
    {
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: { name: 'Bash', args: { command: 'ls' } },
                thoughtSignature: 'encrypted-sig-abc',
              },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    },
    'claude-sonnet-4-5',
  );

  const toolBlock = (anthropicRes.content as Array<{ id: string }>)[0];
  const nextReq = anthropicToGeminiRequest({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'user', content: 'run ls' },
      { role: 'assistant', content: anthropicRes.content as never },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolBlock.id, content: 'ok' }],
      },
    ],
  });

  const modelParts = (
    nextReq.contents as Array<{ parts: Array<{ thoughtSignature?: string }> }>
  )[1].parts;
  assert.equal(modelParts[0].thoughtSignature, 'encrypted-sig-abc');
});

test('createGeminiToAnthropicStream converts Gemini SSE chunks to Anthropic SSE events', async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":2}}\n\n',
        ),
      );
      controller.enqueue(
        encoder.encode(
          'data: {"candidates":[{"content":{"parts":[{"text":"world!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":4}}\n\n',
        ),
      );
      controller.close();
    },
  });

  const outStream = createGeminiToAnthropicStream(upstream, 'gemini/gemini-2.5-flash');
  const text = await new Response(outStream).text();

  assert.match(text, /event: message_start/);
  assert.match(text, /event: content_block_start/);
  assert.match(text, /"text":"Hello "/);
  assert.match(text, /"text":"world!"/);
  assert.match(text, /event: content_block_stop/);
  assert.match(text, /event: message_delta/);
  assert.match(text, /event: message_stop/);
});

test('routes /v1/messages, /v1/chat/completions, and /aistudio/v1beta/* to correct upstream keys', async () => {
  const calls: Array<{ url: string; headers: Headers; body?: string }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, headers, body });

    if (url.includes(':generateContent')) {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Hi from AI Studio' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const app = createApp(() => makeConfig());

    // 1. Anthropic /v1/messages with aistudio/ prefix
    const msgRes = await app.request('/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gw-test-secret',
      },
      body: JSON.stringify({
        model: 'aistudio/gemini-2.5-flash',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    assert.equal(msgRes.status, 200);
    assert.equal(msgRes.headers.get('x-gateway-provider'), 'aistudio');
    assert.equal(calls[0].headers.get('x-goog-api-key'), 'aistudio-key-456');
    assert.match(calls[0].url, /models\/gemini-2\.5-flash:generateContent$/);

    // 2. OpenAI /v1/chat/completions with gemini/ prefix
    const oaRes = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer gw-test-secret',
      },
      body: JSON.stringify({
        model: 'gemini/gemini-2.5-pro',
        store: false,
        metadata: { source: 'dsh' },
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    assert.equal(oaRes.status, 200);
    assert.equal(oaRes.headers.get('x-gateway-provider'), 'gemini');
    assert.equal(calls[1].headers.get('authorization'), 'Bearer gemini-key-123');
    const forwardedOpenAI = JSON.parse(calls[1].body!) as Record<string, unknown>;
    assert.equal(forwardedOpenAI.model, 'gemini-2.5-pro');
    assert.equal('store' in forwardedOpenAI, false);
    assert.equal('metadata' in forwardedOpenAI, false);

    // 3. Native Gemini /aistudio/v1beta/* passthrough strips ?key=
    const gemRes = await app.request(
      '/aistudio/v1beta/models/gemini-2.5-flash:generateContent?key=gw-test-secret',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [] }),
      },
    );
    assert.equal(gemRes.status, 200);
    assert.equal(calls[2].headers.get('x-goog-api-key'), 'aistudio-key-456');
    assert.equal(
      calls[2].url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fails over to next key within the same provider on HTTP 429', async () => {
  clearCooldowns();
  const attemptedKeys: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const key = new Headers(init?.headers).get('x-goog-api-key') ?? '';
    attemptedKeys.push(key);

    if (key === 'aistudio-key-1') {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Recovered on key 2' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 4 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const app = createApp(() =>
      makeConfig({
        aistudioApiKeys: ['aistudio-key-1', 'aistudio-key-2'],
      }),
    );

    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gw-test-secret',
      },
      body: JSON.stringify({
        model: 'aistudio/gemini-2.5-flash',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });

    assert.equal(res.status, 200);
    assert.deepEqual(attemptedKeys, ['aistudio-key-1', 'aistudio-key-2']);
    const json = (await res.json()) as { content: Array<{ text: string }> };
    assert.equal(json.content[0].text, 'Recovered on key 2');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetches live models from Google /v1beta/models when override is not set', async () => {
  clearModelsCache();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        models: [
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent', 'countTokens'],
          },
          {
            name: 'models/text-embedding-004',
            displayName: 'Text Embedding 004',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const app = createApp(() =>
      makeConfig({
        aistudioApiKeys: [],
        geminiModelsOverride: false,
      }),
    );

    const res = await app.request('/v1/models', {
      headers: { authorization: 'Bearer gw-test-secret' },
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { data: Array<{ id: string }> };
    assert.deepEqual(
      json.data.map((m) => m.id),
      ['gemini/auto', 'gemini/gemini-2.5-pro'],
    );
  } finally {
    clearModelsCache();
    globalThis.fetch = originalFetch;
  }
});

test('returns Anthropic model discovery schema with claude-* IDs when anthropic-version header is present', async () => {
  const app = createApp(() => makeConfig());
  const res = await app.request('/v1/models', {
    headers: {
      'x-api-key': 'gw-test-secret',
      'anthropic-version': '2023-06-01',
    },
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as {
    data: Array<{ type: string; id: string; created_at: string; display_name: string }>;
    has_more: boolean;
    first_id: string;
    last_id: string;
  };
  assert.equal(json.has_more, false);
  assert.equal(json.first_id, 'claude-opus-4-5');
  assert.equal(json.last_id, 'claude-haiku-4-5');
  assert.equal(json.data[0].type, 'model');
  assert.equal(json.data[0].display_name, 'Claude Opus 4.5 (gemini-3.8-flash)');
  assert.equal(json.data[0].created_at, '2025-10-01T00:00:00Z');

  const resolvedSonnet = resolveProvider(makeConfig(), { model: 'claude-sonnet-4-5' });
  assert.equal(resolvedSonnet.provider, 'gemini');
  assert.equal(resolvedSonnet.upstreamModel, 'gemini-3.5-flash-lite');

  const resolvedHaiku = resolveProvider(makeConfig(), {
    explicitProvider: 'aistudio',
    model: 'claude-haiku-4-5',
  });
  assert.equal(resolvedHaiku.provider, 'aistudio');
  assert.equal(resolvedHaiku.upstreamModel, 'gemini-2.5-flash-lite');
});

test('falls back to next free-tier model when Claude alias hits 429 across all keys', async () => {
  const attemptedUrls: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    attemptedUrls.push(url);

    if (url.includes('gemini-3.5-flash-lite')) {
      return new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Fallback succeeded' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const app = createApp(() => makeConfig());
    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gw-test-secret',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-gateway-model'), 'gemini-3.8-flash');
    assert.equal(attemptedUrls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('local config store persists keys, toggles, and removals', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'angtropek-test-'));
  const cfgPath = path.join(tmpDir, 'config.json');

  try {
    const initial = readStoredConfig(cfgPath);
    assert.ok(initial.gatewayKeys[0].startsWith('gw-'));

    const afterAdd = addProviderKey('gemini', 'AIza-test-1', 'work', cfgPath);
    assert.equal(afterAdd.providers.gemini.length, 1);
    assert.equal(afterAdd.providers.gemini[0].label, 'work');

    const keyId = afterAdd.providers.gemini[0].id;
    const afterToggle = toggleProviderKey('gemini', keyId, false, cfgPath);
    assert.equal(afterToggle.providers.gemini[0].enabled, false);

    const afterRemove = removeProviderKey('gemini', keyId, cfgPath);
    assert.equal(afterRemove.providers.gemini.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dashboard UI and admin API serve state and manage keys', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'angtropek-dash-'));
  const prevEnv = process.env.ANGTROPEK_CONFIG_PATH;
  process.env.ANGTROPEK_CONFIG_PATH = path.join(tmpDir, 'config.json');
  clearRequestLogs();

  try {
    const app = createApp(() => makeConfig());

    const htmlRes = await app.request('/');
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /AngTropek AI Gateway/);

    const addRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'aistudio', key: 'AIza-local-99', label: 'personal' }),
    });
    assert.equal(addRes.status, 200);

    const stateRes = await app.request('/api/admin/state');
    assert.equal(stateRes.status, 200);
    const state = (await stateRes.json()) as {
      providers: { aistudio: Array<{ label: string }> };
      logs: unknown[];
    };
    assert.equal(state.providers.aistudio[0].label, 'personal');
    assert.ok(Array.isArray(getRequestLogs()));
  } finally {
    if (prevEnv === undefined) {
      delete process.env.ANGTROPEK_CONFIG_PATH;
    } else {
      process.env.ANGTROPEK_CONFIG_PATH = prevEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto model cycles round-robin across requests and fails over on 429 in OpenAI and Anthropic routes', async () => {
  resetAutoCycleCursor();
  const seenOpenAIModels: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/v1beta/openai/chat/completions')) {
      const parsed = JSON.parse(init?.body as string) as { model: string };
      seenOpenAIModels.push(parsed.model);
      if (parsed.model === 'gemini-3.5-flash-lite') {
        return new Response(JSON.stringify({ error: { message: '429' } }), { status: 429 });
      }
      return new Response(JSON.stringify({ id: 'chatcmpl-1', choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Auto OK' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const app = createApp(() => makeConfig());

    // 1. OpenAI route with aistudio/auto: starts at gemini-3.5-flash-lite (429) -> cycles to gemini-3.8-flash (200)
    const oaRes = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer gw-test-secret',
      },
      body: JSON.stringify({
        model: 'aistudio/auto',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    assert.equal(oaRes.status, 200);
    assert.equal(oaRes.headers.get('x-gateway-provider'), 'aistudio');
    assert.equal(oaRes.headers.get('x-gateway-model'), 'gemini-3.8-flash');
    assert.deepEqual(seenOpenAIModels, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);

    // 2. Anthropic route with auto: round-robin cursor advances to next model (gemini-3.8-flash)
    const antRes = await app.request('/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gw-test-secret',
      },
      body: JSON.stringify({
        model: 'auto',
        max_tokens: 32,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    assert.equal(antRes.status, 200);
    assert.equal(antRes.headers.get('x-gateway-model'), 'gemini-3.8-flash');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('imports Gemini CLI oauth_creds.json, routes to cloudcode-pa, and fails over cross-pool to AI Studio on 429', async () => {
  clearCooldowns();
  resetAutoCycleCursor();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'angtropek-oauth-'));
  const credsPath = path.join(tmpDir, 'oauth_creds.json');
  const cfgPath = path.join(tmpDir, 'config.json');
  const prevCfg = process.env.ANGTROPEK_CONFIG_PATH;
  process.env.ANGTROPEK_CONFIG_PATH = cfgPath;

  fs.writeFileSync(
    credsPath,
    JSON.stringify({
      access_token: 'ya29.test-token',
      refresh_token: '1//test-refresh',
      expiry_date: Date.now() + 3600_000,
    }),
  );

  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  try {
    const imported = importGeminiCliCredsFromFile(credsPath, 'my-cli');
    assert.equal(imported.imported, true);
    const stored = readStoredConfig(cfgPath);
    assert.equal(stored.providers.geminiOAuth.length, 1);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);

      if (url.includes(':loadCodeAssist')) {
        return new Response(
          JSON.stringify({ cloudaicompanionProject: 'proj-cloudcode-1' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('cloudcode-pa.googleapis.com')) {
        // Simulate 429 on Gemini CLI OAuth pool to verify cross-pool failover to AI Studio
        return new Response(JSON.stringify({ error: { message: '429' } }), {
          status: 429,
        });
      }

      return new Response(
        JSON.stringify({
          id: 'chatcmpl-fallback',
          choices: [{ index: 0, message: { role: 'assistant', content: 'From AI Studio' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = createApp(() =>
      makeConfig({
        geminiApiKeys: [],
        geminiOAuthAccounts: stored.providers.geminiOAuth,
        aistudioApiKeys: ['aistudio-key-456'],
        freeTierFallbackModels: ['gemini-3.5-flash-lite'],
      }),
    );

    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer gw-test-secret',
      },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-gateway-provider'), 'aistudio');
    assert.ok(calledUrls.some((u) => u.includes('cloudcode-pa.googleapis.com/v1internal:loadCodeAssist')));
    assert.ok(calledUrls.some((u) => u.includes('cloudcode-pa.googleapis.com/v1internal:generateContent')));
    assert.ok(calledUrls.some((u) => u.includes('/v1beta/openai/chat/completions')));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevCfg === undefined) {
      delete process.env.ANGTROPEK_CONFIG_PATH;
    } else {
      process.env.ANGTROPEK_CONFIG_PATH = prevCfg;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports PKCE OAuth start and manual paste exchange for multiple Google accounts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'angtropek-pkce-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const prevCfg = process.env.ANGTROPEK_CONFIG_PATH;
  process.env.ANGTROPEK_CONFIG_PATH = cfgPath;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'ya29.new-account',
          refresh_token: '1//new-refresh',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ email: 'second@gmail.com' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const started = startGeminiOAuthFlow({
      origin: 'http://localhost:20129',
      clientId: 'test-client-id.apps.googleusercontent.com',
      label: 'account-2',
    });
    assert.match(started.authUrl, /accounts\.google\.com\/o\/oauth2\/v2\/auth/);
    assert.match(started.authUrl, /code_challenge=/);

    const pastedUrl = `http://localhost:20129/api/admin/gemini-oauth/callback?code=4/test-auth-code&state=${started.state}`;
    const exchanged = await completeGeminiOAuthFlow({ input: pastedUrl });
    assert.equal(exchanged.ok, true);
    assert.equal(exchanged.label, 'account-2');

    // Also test pasting raw oauth_creds.json directly
    const jsonRes = await completeGeminiOAuthFlow({
      input: JSON.stringify({
        access_token: 'ya29.pasted-json',
        refresh_token: '1//pasted-refresh',
      }),
      label: 'account-3',
    });
    assert.equal(jsonRes.ok, true);

    const stored = readStoredConfig(cfgPath);
    assert.equal(stored.providers.geminiOAuth.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevCfg === undefined) {
      delete process.env.ANGTROPEK_CONFIG_PATH;
    } else {
      process.env.ANGTROPEK_CONFIG_PATH = prevCfg;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
