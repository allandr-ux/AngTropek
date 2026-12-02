/**
 * Gemini CLI / Code Assist OAuth integration (cloudcode-pa.googleapis.com).
 * Provides access to Google's separate Gemini CLI free quota alongside AI Studio API keys.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addGeminiOAuthAccount,
  readStoredConfig,
  updateGeminiOAuthAccount,
  writeStoredConfig,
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

interface PendingOAuthFlow {
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  label?: string;
  createdAt: number;
}

const pendingOAuthFlows = new Map<string, PendingOAuthFlow>();

function toBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Resolves OAuth client credentials from explicit input, env vars, or stored config/accounts.
 */
export function resolveOAuthClientCredentials(
  explicitClientId?: string,
  explicitClientSecret?: string,
): { clientId?: string; clientSecret?: string } {
  const stored = readStoredConfig();
  const fromAccount = stored.providers.geminiOAuth.find((a) => a.clientId);
  const clientId =
    explicitClientId?.trim() ||
    process.env.GEMINI_OAUTH_CLIENT_ID?.trim() ||
    stored.oauthClient?.clientId ||
    fromAccount?.clientId;
  const clientSecret =
    explicitClientSecret?.trim() ||
    process.env.GEMINI_OAUTH_CLIENT_SECRET?.trim() ||
    stored.oauthClient?.clientSecret ||
    fromAccount?.clientSecret;
  return { clientId, clientSecret };
}

/**
 * Starts a PKCE Google OAuth2 flow for adding another Gemini account.
 */
export function startGeminiOAuthFlow(options: {
  origin: string;
  clientId?: string;
  clientSecret?: string;
  label?: string;
}): { authUrl: string; state: string; redirectUri: string } {
  const resolved = resolveOAuthClientCredentials(
    options.clientId,
    options.clientSecret,
  );
  if (!resolved.clientId) {
    throw new Error(
      'Google OAuth Client ID is required. Enter a Client ID or set GEMINI_OAUTH_CLIENT_ID.',
    );
  }

  // Persist client credentials for future account logins
  const stored = readStoredConfig();
  stored.oauthClient = {
    clientId: resolved.clientId,
    ...(resolved.clientSecret ? { clientSecret: resolved.clientSecret } : {}),
  };
  writeStoredConfig(stored);

  const state = toBase64Url(crypto.randomBytes(16));
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(
    crypto.createHash('sha256').update(codeVerifier).digest(),
  );
  const redirectUri = `${options.origin.replace(/\/+$/, '')}/api/admin/gemini-oauth/callback`;

  pendingOAuthFlows.set(state, {
    codeVerifier,
    clientId: resolved.clientId,
    clientSecret: resolved.clientSecret,
    redirectUri,
    label: options.label?.trim() || undefined,
    createdAt: Date.now(),
  });

  // Prune flows older than 15 minutes
  for (const [k, v] of pendingOAuthFlows.entries()) {
    if (Date.now() - v.createdAt > 15 * 60_000) {
      pendingOAuthFlows.delete(k);
    }
  }

  const params = new URLSearchParams({
    client_id: resolved.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope:
      'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email',
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });

  return {
    authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    state,
    redirectUri,
  };
}

function parsePastedAuthInput(input: string): {
  rawCreds?: RawGeminiCliCreds;
  code?: string;
  state?: string;
} {
  const trimmed = input.trim();
  if (trimmed.startsWith('{')) {
    return { rawCreds: JSON.parse(trimmed) as RawGeminiCliCreds };
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const url = new URL(trimmed);
    return {
      code: url.searchParams.get('code') || undefined,
      state: url.searchParams.get('state') || undefined,
    };
  }

  if (trimmed.includes('code=')) {
    const query = trimmed.startsWith('?') ? trimmed.slice(1) : trimmed;
    const params = new URLSearchParams(query);
    return {
      code: params.get('code') || undefined,
      state: params.get('state') || undefined,
    };
  }

  return { code: trimmed };
}

/**
 * Completes an OAuth flow from a callback URL, raw authorization code, or pasted JSON.
 */
export async function completeGeminiOAuthFlow(options: {
  input: string;
  state?: string;
  label?: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<{ ok: boolean; label: string }> {
  const parsed = parsePastedAuthInput(options.input);

  if (parsed.rawCreds) {
    if (!parsed.rawCreds.refresh_token && !parsed.rawCreds.access_token) {
      throw new Error('Pasted JSON must include refresh_token or access_token.');
    }
    const label = options.label?.trim() || 'gemini-oauth';
    addGeminiOAuthAccount({
      label,
      accessToken: parsed.rawCreds.access_token || '',
      refreshToken: parsed.rawCreds.refresh_token || '',
      expiryDate: parsed.rawCreds.expiry_date,
      clientId: parsed.rawCreds.client_id || options.clientId,
      clientSecret: parsed.rawCreds.client_secret || options.clientSecret,
      projectId: parsed.rawCreds.project_id,
    });
    return { ok: true, label };
  }

  const code = parsed.code;
  if (!code) {
    throw new Error('Could not find an authorization code in the pasted input.');
  }

  const stateKey = options.state || parsed.state;
  const pending = stateKey ? pendingOAuthFlows.get(stateKey) : undefined;
  if (stateKey && pending) {
    pendingOAuthFlows.delete(stateKey);
  }

  const creds = resolveOAuthClientCredentials(
    pending?.clientId || options.clientId,
    pending?.clientSecret || options.clientSecret,
  );
  if (!creds.clientId) {
    throw new Error('OAuth Client ID is missing for token exchange.');
  }

  const tokenParams = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: creds.clientId,
    redirect_uri: pending?.redirectUri || 'http://localhost',
  });
  if (creds.clientSecret) {
    tokenParams.set('client_secret', creds.clientSecret);
  }
  if (pending?.codeVerifier) {
    tokenParams.set('code_verifier', pending.codeVerifier);
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenParams.toString(),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Token exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!tokenData.access_token && !tokenData.refresh_token) {
    throw new Error('Google did not return access_token or refresh_token.');
  }

  // Try to fetch user email for a clear account label
  let emailLabel: string | undefined;
  if (tokenData.access_token) {
    try {
      const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { authorization: `Bearer ${tokenData.access_token}` },
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        emailLabel = userJson.email;
      }
    } catch {
      // Optional label lookup
    }
  }

  const finalLabel =
    options.label?.trim() || pending?.label || emailLabel || 'gemini-oauth';

  addGeminiOAuthAccount({
    label: finalLabel,
    accessToken: tokenData.access_token || '',
    refreshToken: tokenData.refresh_token || '',
    expiryDate: tokenData.expires_in
      ? Date.now() + tokenData.expires_in * 1000
      : undefined,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
  });

  return { ok: true, label: finalLabel };
}
