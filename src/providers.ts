/**
 * Provider and quota resolution with per-provider multi-key 429 failover.
 * Keeps Google Gemini (GEMINI_API_KEY) and Google AI Studio (AISTUDIO_API_KEY)
 * strictly separated so each maintains its own quota pool.
 */

import type { GatewayConfig, ProviderId } from './config.js';
import { markKeyCooldown, orderKeysByHealth } from './logger.js';

export interface ResolvedProvider {
  provider: ProviderId;
  apiKeys: string[];
  upstreamModel: string;
  isClaudeAlias: boolean;
  isAuto: boolean;
  baseUrl: string;
}

let autoCycleCursor = 0;

/**
 * Returns a rotated copy of the fallback/auto model list starting from an
 * advancing round-robin cursor so `auto` spreads load and cycles on 429/404.
 */
export function getAutoModelSequence(models: string[]): string[] {
  if (models.length <= 1) return [...models];
  const start = autoCycleCursor % models.length;
  autoCycleCursor = (autoCycleCursor + 1) % models.length;
  return [...models.slice(start), ...models.slice(0, start)];
}

export function resetAutoCycleCursor(): void {
  autoCycleCursor = 0;
}

export class ProviderResolutionError extends Error {
  readonly status: 400 | 503;
  readonly code: string;

  constructor(message: string, status: 400 | 503, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Strips an optional `gemini/`, `aistudio/`, `claude-gemini-`, or `claude-aistudio-`
 * prefix from a model ID, and maps standard `claude-*` names to Gemini models.
 */
export function parseModelPrefix(
  model: string,
  config?: Pick<
    GatewayConfig,
    'claudeOpusModel' | 'claudeSonnetModel' | 'claudeHaikuModel' | 'freeTierFallbackModels'
  >,
): {
  prefixedProvider?: ProviderId;
  upstreamModel: string;
  isClaudeAlias: boolean;
  isAuto: boolean;
} {
  let trimmed = model.trim();
  if (trimmed.startsWith('anthropic/')) {
    trimmed = trimmed.slice('anthropic/'.length);
  }
  if (trimmed.startsWith('gemini/')) {
    const rest = trimmed.slice('gemini/'.length);
    if (rest === 'auto') {
      return {
        prefixedProvider: 'gemini',
        upstreamModel: config?.freeTierFallbackModels[0] ?? 'gemini-3.5-flash-lite',
        isClaudeAlias: false,
        isAuto: true,
      };
    }
    return {
      prefixedProvider: 'gemini',
      upstreamModel: rest,
      isClaudeAlias: false,
      isAuto: false,
    };
  }
  if (trimmed.startsWith('aistudio/')) {
    const rest = trimmed.slice('aistudio/'.length);
    if (rest === 'auto') {
      return {
        prefixedProvider: 'aistudio',
        upstreamModel: config?.freeTierFallbackModels[0] ?? 'gemini-3.5-flash-lite',
        isClaudeAlias: false,
        isAuto: true,
      };
    }
    return {
      prefixedProvider: 'aistudio',
      upstreamModel: rest,
      isClaudeAlias: false,
      isAuto: false,
    };
  }
  if (trimmed === 'auto') {
    return {
      upstreamModel: config?.freeTierFallbackModels[0] ?? 'gemini-3.5-flash-lite',
      isClaudeAlias: false,
      isAuto: true,
    };
  }
  if (trimmed.startsWith('claude-')) {
    if (trimmed.includes('haiku')) {
      return {
        upstreamModel: config?.claudeHaikuModel ?? 'gemini-2.5-flash-lite',
        isClaudeAlias: true,
        isAuto: false,
      };
    }
    if (trimmed.includes('opus')) {
      return {
        upstreamModel: config?.claudeOpusModel ?? 'gemini-3.8-flash',
        isClaudeAlias: true,
        isAuto: false,
      };
    }
    return {
      upstreamModel: config?.claudeSonnetModel ?? 'gemini-3.5-flash-lite',
      isClaudeAlias: true,
      isAuto: false,
    };
  }
  return { upstreamModel: trimmed, isClaudeAlias: false, isAuto: false };
}

/**
 * Resolves which provider key pool to use based on an explicit route provider
 * (e.g., /aistudio/...) or model prefix (e.g., aistudio/gemini-2.5-flash).
 */
export function resolveProvider(
  config: GatewayConfig,
  options: {
    explicitProvider?: ProviderId;
    model?: string;
  } = {},
): ResolvedProvider {
  const { prefixedProvider, upstreamModel, isClaudeAlias, isAuto } = options.model
    ? parseModelPrefix(options.model, config)
    : { prefixedProvider: undefined, upstreamModel: '', isClaudeAlias: false, isAuto: false };

  if (
    options.explicitProvider &&
    prefixedProvider &&
    options.explicitProvider !== prefixedProvider
  ) {
    throw new ProviderResolutionError(
      `Model prefix "${prefixedProvider}/" conflicts with route provider "${options.explicitProvider}".`,
      400,
      'provider_mismatch',
    );
  }

  let targetProvider: ProviderId | undefined =
    options.explicitProvider ?? prefixedProvider;

  if (!targetProvider) {
    // Default unprefixed requests to gemini if configured, otherwise aistudio
    if (config.geminiApiKeys.length > 0) {
      targetProvider = 'gemini';
    } else if (config.aistudioApiKeys.length > 0) {
      targetProvider = 'aistudio';
    } else {
      throw new ProviderResolutionError(
        'Neither GEMINI_API_KEY nor AISTUDIO_API_KEY is configured.',
        503,
        'no_provider_configured',
      );
    }
  }

  const apiKeys =
    targetProvider === 'gemini' ? config.geminiApiKeys : config.aistudioApiKeys;

  if (apiKeys.length === 0) {
    const envName =
      targetProvider === 'gemini' ? 'GEMINI_API_KEY' : 'AISTUDIO_API_KEY';
    throw new ProviderResolutionError(
      `Provider "${targetProvider}" is not configured (${envName} is missing).`,
      503,
      'provider_not_configured',
    );
  }

  return {
    provider: targetProvider,
    apiKeys,
    upstreamModel,
    isClaudeAlias,
    isAuto,
    baseUrl: config.geminiBaseUrl,
  };
}

export interface FailoverResult {
  response: Response;
  usedKey: string;
  failovers: number;
}

/**
 * Executes an upstream fetch across a provider's key pool, prioritizing healthy
 * (non-cooldown) keys and failing over on HTTP 429 (quota/rate limit).
 */
export async function fetchWithQuotaFailoverDetailed(
  apiKeys: string[],
  makeRequest: (apiKey: string) => { url: string; init: RequestInit },
): Promise<FailoverResult> {
  const orderedKeys = orderKeysByHealth(apiKeys);
  let lastResponse: Response | undefined;
  let lastKey = orderedKeys[0] ?? '';
  let failovers = 0;

  for (let i = 0; i < orderedKeys.length; i += 1) {
    const currentKey = orderedKeys[i];
    lastKey = currentKey;
    const { url, init } = makeRequest(currentKey);
    const res = await fetch(url, init);
    lastResponse = res;

    if (res.status === 429) {
      markKeyCooldown(currentKey);
      if (i < orderedKeys.length - 1) {
        failovers += 1;
        // Drain the 429 body before retrying with the next key
        await res.body?.cancel().catch(() => undefined);
        continue;
      }
    }

    return { response: res, usedKey: currentKey, failovers };
  }

  return { response: lastResponse!, usedKey: lastKey, failovers };
}

export async function fetchWithQuotaFailover(
  apiKeys: string[],
  makeRequest: (apiKey: string) => { url: string; init: RequestInit },
): Promise<Response> {
  const { response } = await fetchWithQuotaFailoverDetailed(apiKeys, makeRequest);
  return response;
}
