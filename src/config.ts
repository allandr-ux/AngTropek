/**
 * Central configuration loader reading gateway and upstream provider settings
 * from environment variables at runtime (compatible with Render and Vercel).
 */

export type ProviderId = 'gemini' | 'aistudio';

export interface GatewayConfig {
  gatewayKeys: string[];
  geminiApiKeys: string[];
  aistudioApiKeys: string[];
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

const DEFAULT_FREE_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
];

function parseCommaList(value: string | undefined, fallback: string[] = []): string[] {
  if (!value) return fallback;
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

function combineKeys(...values: Array<string | undefined>): string[] {
  const combined = values.filter(Boolean).join(',');
  return Array.from(new Set(parseCommaList(combined)));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  return {
    gatewayKeys: combineKeys(env.GATEWAY_API_KEY, env.GATEWAY_API_KEYS),
    geminiApiKeys: combineKeys(env.GEMINI_API_KEY, env.GEMINI_API_KEYS),
    aistudioApiKeys: combineKeys(env.AISTUDIO_API_KEY, env.AISTUDIO_API_KEYS),
    geminiBaseUrl: (env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
    geminiModels: parseCommaList(env.GEMINI_MODELS, DEFAULT_MODELS),
    aistudioModels: parseCommaList(env.AISTUDIO_MODELS, DEFAULT_MODELS),
    geminiModelsOverride: Boolean(env.GEMINI_MODELS?.trim()),
    aistudioModelsOverride: Boolean(env.AISTUDIO_MODELS?.trim()),
    claudeOpusModel: env.CLAUDE_OPUS_MODEL?.trim() || 'gemini-3.8-flash',
    claudeSonnetModel: env.CLAUDE_SONNET_MODEL?.trim() || 'gemini-3.5-flash-lite',
    claudeHaikuModel: env.CLAUDE_HAIKU_MODEL?.trim() || 'gemini-2.5-flash-lite',
    freeTierFallbackModels: parseCommaList(
      env.FREE_TIER_FALLBACK_MODELS,
      DEFAULT_FREE_FALLBACK_MODELS,
    ),
    port: Number(env.PORT) || 3000,
  };
}
