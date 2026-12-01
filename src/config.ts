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
  port: number;
}

const DEFAULT_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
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
    port: Number(env.PORT) || 3000,
  };
}
