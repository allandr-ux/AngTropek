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

export interface StoredConfig {
  port: number;
  gatewayKeys: string[];
  providers: {
    gemini: StoredProviderKey[];
    aistudio: StoredProviderKey[];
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
      providers: {
        gemini: Array.isArray(parsed.providers?.gemini)
          ? parsed.providers!.gemini
          : [],
        aistudio: Array.isArray(parsed.providers?.aistudio)
          ? parsed.providers!.aistudio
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

export function maskApiKey(key: string): string {
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}
