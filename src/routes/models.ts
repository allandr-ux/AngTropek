/**
 * Model discovery endpoints (/v1/models, /gemini/v1/models, /aistudio/v1/models).
 * Dynamically fetches all available models from Google's /v1beta/models API
 * (with a 5-minute in-memory cache and static fallback), unless overridden by env vars.
 */

import { Hono } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import { fetchWithQuotaFailover } from '../providers.js';

interface OpenAIModelEntry {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
  display_name: string;
}

interface AnthropicModelEntry {
  type: 'model';
  id: string;
  display_name: string;
  created_at: string;
}

interface GoogleModelItem {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

interface CachedProviderModels {
  expiresAt: number;
  models: Array<{ id: string; displayName: string }>;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const modelCache = new Map<ProviderId, CachedProviderModels>();

export function clearModelsCache(): void {
  modelCache.clear();
}

async function fetchLiveModelsForProvider(
  provider: ProviderId,
  apiKeys: string[],
  baseUrl: string,
  fallbackIds: string[],
): Promise<Array<{ id: string; displayName: string }>> {
  const cached = modelCache.get(provider);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.models;
  }

  try {
    const res = await fetchWithQuotaFailover(apiKeys, (apiKey) => ({
      url: `${baseUrl}/v1beta/models?pageSize=1000`,
      init: {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
        },
      },
    }));

    if (res.ok) {
      const json = (await res.json()) as { models?: GoogleModelItem[] };
      const items = (json.models ?? [])
        .filter((m) => {
          if (!m.name) return false;
          if (!Array.isArray(m.supportedGenerationMethods)) return true;
          return m.supportedGenerationMethods.includes('generateContent');
        })
        .map((m) => {
          const id = m.name!.replace(/^models\//, '');
          return {
            id,
            displayName: m.displayName || id,
          };
        });

      if (items.length > 0) {
        modelCache.set(provider, {
          expiresAt: Date.now() + CACHE_TTL_MS,
          models: items,
        });
        return items;
      }
    }
  } catch {
    // Fall back to configured/default model list if upstream is unreachable
  }

  return fallbackIds.map((id) => ({ id, displayName: id }));
}

async function getProviderModelItems(
  config: GatewayConfig,
  scopedProvider?: ProviderId,
): Promise<Array<{ provider: ProviderId; id: string; displayName: string }>> {
  const results: Array<{ provider: ProviderId; id: string; displayName: string }> = [];

  const hasGemini =
    config.geminiApiKeys.length > 0 || config.geminiOAuthAccounts.length > 0;
  if (hasGemini && (!scopedProvider || scopedProvider === 'gemini')) {
    const models =
      config.geminiModelsOverride || config.geminiApiKeys.length === 0
        ? config.geminiModels.map((id) => ({ id, displayName: id }))
        : await fetchLiveModelsForProvider(
            'gemini',
            config.geminiApiKeys,
            config.geminiBaseUrl,
            config.geminiModels,
          );

    for (const model of models) {
      results.push({ provider: 'gemini', id: model.id, displayName: model.displayName });
    }
  }

  if (
    config.aistudioApiKeys.length > 0 &&
    (!scopedProvider || scopedProvider === 'aistudio')
  ) {
    const models = config.aistudioModelsOverride
      ? config.aistudioModels.map((id) => ({ id, displayName: id }))
      : await fetchLiveModelsForProvider(
          'aistudio',
          config.aistudioApiKeys,
          config.geminiBaseUrl,
          config.aistudioModels,
        );

    for (const model of models) {
      results.push({ provider: 'aistudio', id: model.id, displayName: model.displayName });
    }
  }

  return results;
}

function formatOpenAIModels(
  items: Array<{ provider: ProviderId; id: string; displayName: string }>,
  scopedProvider?: ProviderId,
  config?: GatewayConfig,
): { object: 'list'; data: OpenAIModelEntry[] } {
  const created = 1735689600;
  const autoEntries: OpenAIModelEntry[] = [];

  if (scopedProvider) {
    autoEntries.push({
      id: 'auto',
      object: 'model',
      created,
      owned_by: scopedProvider === 'gemini' ? 'google-gemini' : 'google-aistudio',
      display_name: 'Auto (Cycle Free-Tier Models)',
    });
  } else {
    if (
      config &&
      (config.geminiApiKeys.length > 0 || config.geminiOAuthAccounts.length > 0)
    ) {
      autoEntries.push({
        id: 'gemini/auto',
        object: 'model',
        created,
        owned_by: 'google-gemini',
        display_name: 'Gemini: Auto (Cycle Models)',
      });
    }
    if (config && config.aistudioApiKeys.length > 0) {
      autoEntries.push({
        id: 'aistudio/auto',
        object: 'model',
        created,
        owned_by: 'google-aistudio',
        display_name: 'AI Studio: Auto (Cycle Models)',
      });
    }
  }

  const data: OpenAIModelEntry[] = [
    ...autoEntries,
    ...items.map((item) => ({
      id: scopedProvider ? item.id : `${item.provider}/${item.id}`,
      object: 'model' as const,
      created,
      owned_by: item.provider === 'gemini' ? 'google-gemini' : 'google-aistudio',
      display_name: scopedProvider
        ? item.displayName
        : `${item.provider === 'gemini' ? 'Gemini' : 'AI Studio'} (${item.displayName})`,
    })),
  ];
  return { object: 'list', data };
}

/**
 * Formats /v1/models using Anthropic's native schema (type, created_at, has_more, first_id, last_id)
 * and standard claude-* model IDs, which Claude Desktop's Gateway discovery requires.
 */
function formatAnthropicModels(config: GatewayConfig): {
  data: AnthropicModelEntry[];
  has_more: boolean;
  first_id: string;
  last_id: string;
} {
  const data: AnthropicModelEntry[] = [
    {
      type: 'model',
      id: 'claude-opus-4-5',
      display_name: `Claude Opus 4.5 (${config.claudeOpusModel})`,
      created_at: '2025-10-01T00:00:00Z',
    },
    {
      type: 'model',
      id: 'claude-sonnet-4-5',
      display_name: `Claude Sonnet 4.5 (${config.claudeSonnetModel})`,
      created_at: '2025-10-01T00:00:00Z',
    },
    {
      type: 'model',
      id: 'claude-haiku-4-5',
      display_name: `Claude Haiku 4.5 (${config.claudeHaikuModel})`,
      created_at: '2025-10-01T00:00:00Z',
    },
  ];

  return {
    data,
    has_more: false,
    first_id: data[0].id,
    last_id: data[data.length - 1].id,
  };
}

export function registerModelsRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  const handleModels = async (
    c: { req: { header: (name: string) => string | undefined }; json: (data: unknown) => Response },
    scopedProvider?: ProviderId,
  ) => {
    const config = getConfig();
    const userAgent = c.req.header('user-agent') ?? '';
    const isAnthropicClient =
      Boolean(c.req.header('anthropic-version')) || /claude/i.test(userAgent);
    if (isAnthropicClient) {
      return c.json(formatAnthropicModels(config));
    }
    const items = await getProviderModelItems(config, scopedProvider);
    return c.json(formatOpenAIModels(items, scopedProvider, config));
  };

  app.get('/v1/models', (c) => handleModels(c));
  app.get('/models', (c) => handleModels(c));
  app.get('/gemini/v1/models', (c) => handleModels(c, 'gemini'));
  app.get('/gemini/models', (c) => handleModels(c, 'gemini'));
  app.get('/aistudio/v1/models', (c) => handleModels(c, 'aistudio'));
  app.get('/aistudio/models', (c) => handleModels(c, 'aistudio'));
}
