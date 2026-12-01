/**
 * Model discovery endpoints (/v1/models, /gemini/v1/models, /aistudio/v1/models).
 * Used by Claude Desktop ("Test Connection") and DeepSeek Harness ("Fetch available models").
 */

import { Hono } from 'hono';
import type { GatewayConfig, ProviderId } from '../config.js';

interface ModelEntry {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
  display_name: string;
}

function buildModelsList(
  config: GatewayConfig,
  scopedProvider?: ProviderId,
): ModelEntry[] {
  const created = 1735689600;
  const entries: ModelEntry[] = [];

  if (config.geminiApiKey && (!scopedProvider || scopedProvider === 'gemini')) {
    for (const model of config.geminiModels) {
      const id = scopedProvider ? model : `gemini/${model}`;
      entries.push({
        id,
        object: 'model',
        created,
        owned_by: 'google-gemini',
        display_name: scopedProvider ? model : `Gemini (${model})`,
      });
    }
  }

  if (
    config.aistudioApiKey &&
    (!scopedProvider || scopedProvider === 'aistudio')
  ) {
    for (const model of config.aistudioModels) {
      const id = scopedProvider ? model : `aistudio/${model}`;
      entries.push({
        id,
        object: 'model',
        created,
        owned_by: 'google-aistudio',
        display_name: scopedProvider ? model : `AI Studio (${model})`,
      });
    }
  }

  return entries;
}

export function registerModelsRoutes(
  app: Hono,
  getConfig: () => GatewayConfig,
): void {
  app.get('/v1/models', (c) => {
    const data = buildModelsList(getConfig());
    return c.json({ object: 'list', data });
  });

  app.get('/gemini/v1/models', (c) => {
    const data = buildModelsList(getConfig(), 'gemini');
    return c.json({ object: 'list', data });
  });

  app.get('/aistudio/v1/models', (c) => {
    const data = buildModelsList(getConfig(), 'aistudio');
    return c.json({ object: 'list', data });
  });
}
