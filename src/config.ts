/**
 * Central configuration loader reading gateway and upstream provider settings
 * from environment variables at runtime (compatible with Render and Vercel).
 */

export type ProviderId = 'gemini' | 'aistudio';

export interface GatewayConfig {
  gatewayKeys: string[];
  geminiApiKey?: string;
  aistudioApiKey?: string;
  geminiBaseUrl: string;
  geminiModels: string[];
  aistudioModels: string[];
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  // Support both GATEWAY_API_KEY (single or comma-separated) and GATEWAY_API_KEYS
  const rawKeys = [env.GATEWAY_API_KEY, env.GATEWAY_API_KEYS]
    .filter(Boolean)
    .join(',');

  return {
    gatewayKeys: parseCommaList(rawKeys),
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    aistudioApiKey: env.AISTUDIO_API_KEY?.trim() || undefined,
    geminiBaseUrl: (env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
    geminiModels: parseCommaList(env.GEMINI_MODELS, DEFAULT_MODELS),
    aistudioModels: parseCommaList(env.AISTUDIO_MODELS, DEFAULT_MODELS),
    port: Number(env.PORT) || 3000,
  };
}
