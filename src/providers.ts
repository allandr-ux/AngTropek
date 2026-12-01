/**
 * Provider and quota resolution.
 * Keeps Google Gemini (GEMINI_API_KEY) and Google AI Studio (AISTUDIO_API_KEY)
 * strictly separated so each maintains its own quota.
 */

import type { GatewayConfig, ProviderId } from './config.js';

export interface ResolvedProvider {
  provider: ProviderId;
  apiKey: string;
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
 * Strips an optional `gemini/` or `aistudio/` prefix from a model ID.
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
  return { upstreamModel: trimmed };
}

/**
 * Resolves which provider key to use based on an explicit route provider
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
    if (config.geminiApiKey) {
      targetProvider = 'gemini';
    } else if (config.aistudioApiKey) {
      targetProvider = 'aistudio';
    } else {
      throw new ProviderResolutionError(
        'Neither GEMINI_API_KEY nor AISTUDIO_API_KEY is configured.',
        503,
        'no_provider_configured',
      );
    }
  }

  const apiKey =
    targetProvider === 'gemini' ? config.geminiApiKey : config.aistudioApiKey;

  if (!apiKey) {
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
    apiKey,
    upstreamModel,
    baseUrl: config.geminiBaseUrl,
  };
}
