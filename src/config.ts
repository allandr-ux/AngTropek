/**
 * Central configuration loader merging ~/.angtropek/config.json with
 * environment variable overrides (compatible with both local CLI and cloud hosting).
 */

import { readStoredConfig, type StoredOAuthAccount } from './store.js';

export type ProviderId = 'gemini' | 'aistudio';

export interface GatewayConfig {
  gatewayKeys: string[];
  geminiApiKeys: string[];
  aistudioApiKeys: string[];
  geminiOAuthAccounts: StoredOAuthAccount[];
  geminiBaseUrl: string;
  geminiModels: string[];
  aistudioModels: string[];
  geminiModelsOverride: boolean;
  aistudioModelsOverride: boolean;
  claudeOpusModel: string;
  claudeSonnetModel: string;
  claudeHaikuModel: string;
  freeTierFallbackModels: string[];
  port: number;
}

const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.1-pro-preview',
];

function parseCommaList(value: string | undefined, fallback: string[] = []): string[] {
  if (!value) return fallback;
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

function combineUnique(...lists: Array<string[] | undefined>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      if (item && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  return result;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  useLocalStore = true,
): GatewayConfig {
  const stored = useLocalStore ? readStoredConfig() : undefined;

  const envGatewayKeys = parseCommaList(
    [env.GATEWAY_API_KEY, env.GATEWAY_API_KEYS].filter(Boolean).join(','),
  );
  const envGeminiKeys = parseCommaList(
    [env.GEMINI_API_KEY, env.GEMINI_API_KEYS].filter(Boolean).join(','),
  );
  const envAistudioKeys = parseCommaList(
    [env.AISTUDIO_API_KEY, env.AISTUDIO_API_KEYS].filter(Boolean).join(','),
  );

  const storedGeminiKeys = (stored?.providers.gemini ?? [])
    .filter((k) => k.enabled)
    .map((k) => k.key);
  const storedAistudioKeys = (stored?.providers.aistudio ?? [])
    .filter((k) => k.enabled)
    .map((k) => k.key);
  const storedGeminiOAuth = (stored?.providers.geminiOAuth ?? []).filter(
    (a) => a.enabled,
  );

  return {
    gatewayKeys: combineUnique(envGatewayKeys, stored?.gatewayKeys),
    geminiApiKeys: combineUnique(envGeminiKeys, storedGeminiKeys),
    aistudioApiKeys: combineUnique(envAistudioKeys, storedAistudioKeys),
    geminiOAuthAccounts: storedGeminiOAuth,
    geminiBaseUrl: (
      env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com'
    ).replace(/\/+$/, ''),
    geminiModels: parseCommaList(env.GEMINI_MODELS, DEFAULT_MODELS),
    aistudioModels: parseCommaList(env.AISTUDIO_MODELS, DEFAULT_MODELS),
    geminiModelsOverride: Boolean(env.GEMINI_MODELS?.trim()),
    aistudioModelsOverride: Boolean(env.AISTUDIO_MODELS?.trim()),
    claudeOpusModel:
      env.CLAUDE_OPUS_MODEL?.trim() ||
      stored?.claudeAliases.opus ||
      'gemini-3.8-flash',
    claudeSonnetModel:
      env.CLAUDE_SONNET_MODEL?.trim() ||
      stored?.claudeAliases.sonnet ||
      'gemini-3.5-flash-lite',
    claudeHaikuModel:
      env.CLAUDE_HAIKU_MODEL?.trim() ||
      stored?.claudeAliases.haiku ||
      'gemini-2.5-flash-lite',
    freeTierFallbackModels: parseCommaList(
      env.FREE_TIER_FALLBACK_MODELS,
      stored?.freeTierFallbackModels ?? [
        'gemini-3.5-flash-lite',
        'gemini-3.8-flash',
        'gemini-2.5-flash-lite',
      ],
    ),
    port: Number(env.PORT) || stored?.port || 20129,
  };
}
