/**
 * In-memory request log ring buffer and per-key 429 cooldown tracker
 * powering the OmniRoute-style live dashboard and smart key rotation.
 */

import crypto from 'node:crypto';
import type { ProviderId } from './config.js';
import { maskApiKey } from './store.js';

export interface RequestLogEntry {
  id: string;
  timestamp: string;
  protocol: 'anthropic' | 'openai' | 'gemini';
  method: string;
  path: string;
  provider: ProviderId;
  keyMask: string;
  requestedModel: string;
  upstreamModel: string;
  status: number;
  durationMs: number;
  failovers: number;
}

const MAX_LOGS = 200;
const DEFAULT_COOLDOWN_MS = 60_000;

const requestLogs: RequestLogEntry[] = [];
const keyCooldownUntil = new Map<string, number>();

export function recordRequestLog(
  entry: Omit<RequestLogEntry, 'id' | 'timestamp'>,
): void {
  requestLogs.unshift({
    id: crypto.randomUUID().slice(0, 8),
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (requestLogs.length > MAX_LOGS) {
    requestLogs.length = MAX_LOGS;
  }
}

export function getRequestLogs(): RequestLogEntry[] {
  return requestLogs;
}

export function clearRequestLogs(): void {
  requestLogs.length = 0;
}

export function markKeyCooldown(
  apiKey: string,
  durationMs: number = DEFAULT_COOLDOWN_MS,
): void {
  keyCooldownUntil.set(apiKey, Date.now() + durationMs);
}

export function getKeyCooldownRemainingMs(apiKey: string): number {
  const until = keyCooldownUntil.get(apiKey);
  if (!until) return 0;
  const remaining = until - Date.now();
  if (remaining <= 0) {
    keyCooldownUntil.delete(apiKey);
    return 0;
  }
  return remaining;
}

export function orderKeysByHealth(apiKeys: string[]): string[] {
  const healthy: string[] = [];
  const cooling: Array<{ key: string; until: number }> = [];

  for (const key of apiKeys) {
    const remaining = getKeyCooldownRemainingMs(key);
    if (remaining === 0) {
      healthy.push(key);
    } else {
      cooling.push({ key, until: Date.now() + remaining });
    }
  }

  cooling.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooling.map((c) => c.key)];
}

export function clearCooldowns(): void {
  keyCooldownUntil.clear();
}

export function formatLogKeyMask(apiKey: string | undefined): string {
  return apiKey ? maskApiKey(apiKey) : 'none';
}
