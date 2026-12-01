/**
 * Gemini CLI / Code Assist OAuth integration (cloudcode-pa.googleapis.com).
 * Provides access to Google's separate Gemini CLI free quota alongside AI Studio API keys.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addGeminiOAuthAccount,
  updateGeminiOAuthAccount,
  type StoredOAuthAccount,
} from './store.js';

export const CLOUDCODE_BASE_URL = 'https://cloudcode-pa.googleapis.com';

export function getGeminiCliCredsPath(): string {
  if (process.env.GEMINI_CLI_CREDS_PATH?.trim()) {
    return path.resolve(process.env.GEMINI_CLI_CREDS_PATH.trim());
  }
  return path.join(os.homedir(), '.gemini', 'oauth_creds.json');
}

interface RawGeminiCliCreds {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
  client_id?: string;
  client_secret?: string;
  project_id?: string;
}

/**
 * Imports OAuth credentials written by @google/gemini-cli (~/.gemini/oauth_creds.json).
 */
export function importGeminiCliCredsFromFile(
  credsPath: string = getGeminiCliCredsPath(),
  label = 'gemini-cli',
): { imported: boolean; reason?: string } {
  if (!fs.existsSync(credsPath)) {
    return {
      imported: false,
      reason: `File not found at ${credsPath}. Run "npx @google/gemini-cli" and sign in with Google first.`,
    };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as RawGeminiCliCreds;
    if (!raw.access_token && !raw.refresh_token) {
      return {
        imported: false,
        reason: 'oauth_creds.json does not contain access_token or refresh_token.',
      };
    }

    addGeminiOAuthAccount({
      label,
      accessToken: raw.access_token || '',
      refreshToken: raw.refresh_token || '',
      expiryDate: raw.expiry_date,
      clientId: raw.client_id || process.env.GEMINI_OAUTH_CLIENT_ID?.trim(),
      clientSecret: raw.client_secret || process.env.GEMINI_OAUTH_CLIENT_SECRET?.trim(),
      projectId: raw.project_id,
    });
    return { imported: true };
  } catch (err) {
    return {
      imported: false,
      reason: err instanceof Error ? err.message : 'Failed to parse oauth_creds.json',
    };
  }
}

/**
 * Ensures the OAuth account has a valid non-expired access token, refreshing if needed.
 */
export async function ensureFreshAccessToken(
  account: StoredOAuthAccount,
): Promise<string> {
  const needsRefresh =
    !account.accessToken ||
    (typeof account.expiryDate === 'number' &&
      account.expiryDate - Date.now() < 60_000);

  if (!needsRefresh) {
    return account.accessToken;
  }

  const clientId =
    account.clientId || process.env.GEMINI_OAUTH_CLIENT_ID?.trim();
  const clientSecret =
    account.clientSecret || process.env.GEMINI_OAUTH_CLIENT_SECRET?.trim();

  if (!account.refreshToken || !clientId) {
    return account.accessToken;
  }

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
    client_id: clientId,
  });
  if (clientSecret) {
    params.set('client_secret', clientSecret);
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  if (!res.ok) {
    return account.accessToken;
  }

  const data = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (data.access_token) {
    const expiryDate = data.expires_in
      ? Date.now() + data.expires_in * 1000
      : undefined;
    account.accessToken = data.access_token;
    account.expiryDate = expiryDate;
    updateGeminiOAuthAccount(account.id, {
      accessToken: data.access_token,
      expiryDate,
    });
  }

  return account.accessToken;
}

/**
 * Discovers and caches the user's cloudaicompanionProject ID from loadCodeAssist.
 */
export async function ensureCodeAssistProject(
  account: StoredOAuthAccount,
  accessToken: string,
): Promise<string | undefined> {
  if (account.projectId) {
    return account.projectId;
  }

  const res = await fetch(`${CLOUDCODE_BASE_URL}/v1internal:loadCodeAssist`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'GeminiCLI/1.0.0',
    },
    body: JSON.stringify({
      metadata: {
        ideType: 'GEMINI_CLI',
        platform: 'PLATFORM_UNSPECIFIED',
        pluginType: 'GEMINI',
      },
    }),
  });

  if (!res.ok) {
    return undefined;
  }

  const data = (await res.json()) as { cloudaicompanionProject?: string };
  if (data.cloudaicompanionProject) {
    account.projectId = data.cloudaicompanionProject;
    updateGeminiOAuthAccount(account.id, {
      projectId: data.cloudaicompanionProject,
    });
    return data.cloudaicompanionProject;
  }

  return undefined;
}

/**
 * Calls cloudcode-pa.googleapis.com/v1internal:generateContent or streamGenerateContent.
 */
export async function callCodeAssistGenerate(
  account: StoredOAuthAccount,
  model: string,
  geminiRequest: Record<string, unknown>,
  stream: boolean,
): Promise<Response> {
  const accessToken = await ensureFreshAccessToken(account);
  const projectId = await ensureCodeAssistProject(account, accessToken);
  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';

  const envelope: Record<string, unknown> = {
    model,
    request: geminiRequest,
  };
  if (projectId) {
    envelope.project = projectId;
  }

  return fetch(`${CLOUDCODE_BASE_URL}/v1internal:${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'GeminiCLI/1.0.0',
    },
    body: JSON.stringify(envelope),
  });
}

/**
 * Unwraps cloudcode-pa SSE chunks (`{"response":{...}}`) into standard Gemini SSE chunks (`{...}`).
 */
export function unwrapCodeAssistStream(
  upstreamBody: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = upstreamBody.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as { response?: unknown };
            const inner = parsed.response ?? parsed;
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(inner)}\n\n`),
            );
          } catch {
            // Skip partial/malformed lines
          }
        }
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });
}
