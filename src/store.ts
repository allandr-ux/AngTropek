/**
 * Local-first JSON config store (~/.angtropek/config.json) for OmniRoute-style
 * persistent management of gateway keys, provider key pools, and model mappings.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderId } from './config.js';

export interface StoredProviderKey {
  id: string;
  label: string;
  key: string;
  enabled: boolean;
}

export interface StoredOAuthAccount {
  id: string;
  label: string;
  accessToken: string;
  refreshToken: string;
  expiryDate?: number;
  clientId?: string;
  clientSecret?: string;
  projectId?: string;
  enabled: boolean;
}

export interface StoredConfig {
  port: number;
  gatewayKeys: string[];
  oauthClient?: {
    clientId: string;
    clientSecret?: string;
  };
  providers: {
    gemini: StoredProviderKey[];
    aistudio: StoredProviderKey[];
    geminiOAuth: StoredOAuthAccount[];
  };
  claudeAliases: {
    opus: string;
    sonnet: string;
    haiku: string;
  };
  freeTierFallbackModels: string[];
}

export function getDefaultConfigPath(): string {
  if (process.env.ANGTROPEK_CONFIG_PATH?.trim()) {
    return path.resolve(process.env.ANGTROPEK_CONFIG_PATH.trim());
  }
  return path.join(os.homedir(), '.angtropek', 'config.json');
}

function createDefaultStoredConfig(): StoredConfig {
  const generatedKey = `gw-${crypto.randomBytes(18).toString('hex')}`;
  return {
    port: 20129,
    gatewayKeys: [generatedKey],
    providers: {
      gemini: [],
      aistudio: [],
      geminiOAuth: [],
    },
    claudeAliases: {
      opus: 'gemini-3.8-flash',
      sonnet: 'gemini-3.5-flash-lite',
      haiku: 'gemini-2.5-flash-lite',
    },
    freeTierFallbackModels: [
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-2.5-flash-lite',
    ],
  };
}

export function readStoredConfig(
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  try {
    if (!fs.existsSync(configPath)) {
      const initial = createDefaultStoredConfig();
      writeStoredConfig(initial, configPath);
      return initial;
    }
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredConfig>;
    const defaults = createDefaultStoredConfig();

    return {
      port: typeof parsed.port === 'number' ? parsed.port : defaults.port,
      gatewayKeys:
        Array.isArray(parsed.gatewayKeys) && parsed.gatewayKeys.length > 0
          ? parsed.gatewayKeys
          : defaults.gatewayKeys,
      oauthClient: parsed.oauthClient?.clientId
        ? {
            clientId: parsed.oauthClient.clientId,
            ...(parsed.oauthClient.clientSecret
              ? { clientSecret: parsed.oauthClient.clientSecret }
              : {}),
          }
        : undefined,
      providers: {
        gemini: Array.isArray(parsed.providers?.gemini)
          ? parsed.providers!.gemini
          : [],
        aistudio: Array.isArray(parsed.providers?.aistudio)
          ? parsed.providers!.aistudio
          : [],
        geminiOAuth: Array.isArray(parsed.providers?.geminiOAuth)
          ? parsed.providers!.geminiOAuth
          : [],
      },
      claudeAliases: {
        opus: parsed.claudeAliases?.opus || defaults.claudeAliases.opus,
        sonnet: parsed.claudeAliases?.sonnet || defaults.claudeAliases.sonnet,
        haiku: parsed.claudeAliases?.haiku || defaults.claudeAliases.haiku,
      },
      freeTierFallbackModels:
        Array.isArray(parsed.freeTierFallbackModels) &&
        parsed.freeTierFallbackModels.length > 0
          ? parsed.freeTierFallbackModels
          : defaults.freeTierFallbackModels,
    };
  } catch {
    return createDefaultStoredConfig();
  }
}

export function writeStoredConfig(
  config: StoredConfig,
  configPath: string = getDefaultConfigPath(),
): void {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
}

export function addProviderKey(
  provider: ProviderId,
  key: string,
  label?: string,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  const trimmedKey = key.trim();
  if (!trimmedKey) return current;

  const list = current.providers[provider];
  if (!list.some((item) => item.key === trimmedKey)) {
    list.push({
      id: crypto.randomUUID().slice(0, 8),
      label: label?.trim() || `${provider}-${list.length + 1}`,
      key: trimmedKey,
      enabled: true,
    });
    writeStoredConfig(current, configPath);
  }
  return current;
}

export function toggleProviderKey(
  provider: ProviderId,
  id: string,
  enabled: boolean,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  const item = current.providers[provider].find((k) => k.id === id);
  if (item) {
    item.enabled = enabled;
    writeStoredConfig(current, configPath);
  }
  return current;
}

export function removeProviderKey(
  provider: ProviderId,
  id: string,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  current.providers[provider] = current.providers[provider].filter(
    (k) => k.id !== id,
  );
  writeStoredConfig(current, configPath);
  return current;
}

export function addGeminiOAuthAccount(
  account: Omit<StoredOAuthAccount, 'id' | 'enabled'>,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  const existing = current.providers.geminiOAuth.find(
    (a) => a.refreshToken && a.refreshToken === account.refreshToken,
  );
  if (existing) {
    existing.accessToken = account.accessToken;
    existing.expiryDate = account.expiryDate;
    if (account.clientId) existing.clientId = account.clientId;
    if (account.clientSecret) existing.clientSecret = account.clientSecret;
    if (account.projectId) existing.projectId = account.projectId;
    if (account.label) existing.label = account.label;
    existing.enabled = true;
  } else {
    current.providers.geminiOAuth.push({
      id: crypto.randomUUID().slice(0, 8),
      label:
        account.label?.trim() ||
        `gemini-cli-${current.providers.geminiOAuth.length + 1}`,
      accessToken: account.accessToken,
      refreshToken: account.refreshToken,
      expiryDate: account.expiryDate,
      clientId: account.clientId,
      clientSecret: account.clientSecret,
      projectId: account.projectId,
      enabled: true,
    });
  }
  writeStoredConfig(current, configPath);
  return current;
}

export function updateGeminiOAuthAccount(
  id: string,
  patch: Partial<StoredOAuthAccount>,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  const item = current.providers.geminiOAuth.find((a) => a.id === id);
  if (item) {
    Object.assign(item, patch);
    writeStoredConfig(current, configPath);
  }
  return current;
}

export function removeGeminiOAuthAccount(
  id: string,
  configPath: string = getDefaultConfigPath(),
): StoredConfig {
  const current = readStoredConfig(configPath);
  current.providers.geminiOAuth = current.providers.geminiOAuth.filter(
    (a) => a.id !== id,
  );
  writeStoredConfig(current, configPath);
  return current;
}

export function maskApiKey(key: string): string {
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}
