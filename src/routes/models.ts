/**
 * Model discovery endpoints (/v1/models, /gemini/v1/models, /aistudio/v1/models).
 * Dynamically fetches all available models from Google's /v1beta/models API
 * (with a 5-minute in-memory cache and static fallback), unless overridden by env vars.
 */

import { Hono } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';
import { fetchWithQuotaFailover } from '../providers.js';

interface ModelEntry {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
  display_name: string;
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

async function buildModelsList(
  config: GatewayConfig,
  scopedProvider?: ProviderId,
): Promise<ModelEntry[]> {
  const created = 1735689600;
  const entries: ModelEntry[] = [];

  if (
    config.geminiApiKeys.length > 0 &&
    (!scopedProvider || scopedProvider === 'gemini')
  ) {
    const models = config.geminiModelsOverride
      ? config.geminiModels.map((id) => ({ id, displayName: id }))
      : await fetchLiveModelsForProvider(
          'gemini',
          config.geminiApiKeys,
          config.geminiBaseUrl,
          config.geminiModels,
        );

    for (const model of models) {
      const id = scopedProvider ? model.id : `gemini/${model.id}`;
      entries.push({
        id,
        object: 'model',
        created,
        owned_by: 'google-gemini',
        display_name: scopedProvider
          ? model.displayName
          : `Gemini (${model.displayName})`,
      });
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
      const id = scopedProvider ? model.id : `aistudio/${model.id}`;
      entries.push({
        id,
        object: 'model',
        created,
        owned_by: 'google-aistudio',
        display_name: scopedProvider
          ? model.displayName
          : `AI Studio (${model.displayName})`,
      });
    }
  }

  return entries;
}

export function registerModelsRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  app.get('/v1/models', async (c) => {
    const data = await buildModelsList(getConfig());
    return c.json({ object: 'list', data });
  });

  app.get('/gemini/v1/models', async (c) => {
    const data = await buildModelsList(getConfig(), 'gemini');
    return c.json({ object: 'list', data });
  });

  app.get('/aistudio/v1/models', async (c) => {
    const data = await buildModelsList(getConfig(), 'aistudio');
    return c.json({ object: 'list', data });
  });
}
