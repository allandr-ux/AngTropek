/**
 * Provider and quota resolution with per-provider multi-key 429 failover.
 * Keeps Google Gemini (GEMINI_API_KEY) and Google AI Studio (AISTUDIO_API_KEY)
 * strictly separated so each maintains its own quota pool.
 */

import type { GatewayConfig, ProviderId } from './config.js';

export interface ResolvedProvider {
  provider: ProviderId;
  apiKeys: string[];
  upstreamModel: string;
  baseUrl: string;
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
export function parseModelPrefix(model: string): {
  prefixedProvider?: ProviderId;
  upstreamModel: string;
} {
  const trimmed = model.trim();
  if (trimmed.startsWith('gemini/')) {
    return {
      prefixedProvider: 'gemini',
      upstreamModel: trimmed.slice('gemini/'.length),
    };
  }
  if (trimmed.startsWith('aistudio/')) {
    return {
      prefixedProvider: 'aistudio',
      upstreamModel: trimmed.slice('aistudio/'.length),
    };
  }
  if (trimmed.startsWith('claude-gemini-')) {
    return {
      prefixedProvider: 'gemini',
      upstreamModel: trimmed.slice('claude-gemini-'.length),
    };
  }
  if (trimmed.startsWith('claude-aistudio-')) {
    return {
      prefixedProvider: 'aistudio',
      upstreamModel: trimmed.slice('claude-aistudio-'.length),
    };
  }
  if (trimmed.startsWith('claude-')) {
    if (trimmed.includes('haiku')) {
      return { upstreamModel: 'gemini-2.5-flash' };
    }
    return { upstreamModel: 'gemini-2.5-pro' };
  }
  return { upstreamModel: trimmed };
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
  const { prefixedProvider, upstreamModel } = options.model
    ? parseModelPrefix(options.model)
    : { prefixedProvider: undefined, upstreamModel: '' };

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
    baseUrl: config.geminiBaseUrl,
  };
}

/**
 * Executes an upstream fetch across a provider's key pool, failing over
 * to the next key in the same pool whenever upstream returns HTTP 429 (quota/rate limit).
 */
export async function fetchWithQuotaFailover(
  apiKeys: string[],
  makeRequest: (apiKey: string) => { url: string; init: RequestInit },
): Promise<Response> {
  let lastResponse: Response | undefined;

  for (let i = 0; i < apiKeys.length; i += 1) {
    const { url, init } = makeRequest(apiKeys[i]);
    const res = await fetch(url, init);
    lastResponse = res;

    if (res.status !== 429 || i === apiKeys.length - 1) {
      return res;
    }

    // Drain the 429 body before retrying with the next key
    await res.body?.cancel().catch(() => undefined);
  }

  return lastResponse!;
}
