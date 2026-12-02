/**
 * Local Web Dashboard and Admin API (/ and /api/admin/*) for managing
 * provider key pools, Claude Desktop model mappings, and live request logs.
 */

import crypto from 'node:crypto';
import { Hono } from 'hono';
import type { ProviderId } from '../config.js';
import {
  completeGeminiOAuthFlow,
  importGeminiCliCredsFromFile,
  resolveOAuthClientCredentials,
  startGeminiOAuthFlow,
} from '../geminiOAuth.js';
import {
  clearRequestLogs,
  getKeyCooldownRemainingMs,
  getRequestLogs,
} from '../logger.js';
import {
  addGeminiOAuthAccount,
  addProviderKey,
  getDefaultConfigPath,
  maskApiKey,
  readStoredConfig,
  removeGeminiOAuthAccount,
  removeProviderKey,
  toggleProviderKey,
  updateGeminiOAuthAccount,
  writeStoredConfig,
} from '../store.js';
import { DASHBOARD_HTML } from '../ui/dashboardHtml.js';

function isValidProvider(value: unknown): value is ProviderId {
  return value === 'gemini' || value === 'aistudio';
}

export function registerDashboardRoutes(app: Hono): void {
  app.get('/', (c) => c.html(DASHBOARD_HTML));

  app.get('/api/admin/state', (c) => {
    const stored = readStoredConfig();
    const mapPool = (items: typeof stored.providers.gemini) =>
      items.map((item) => ({
        id: item.id,
        label: item.label,
        maskedKey: maskApiKey(item.key),
        enabled: item.enabled,
        cooldownSec: Math.ceil(getKeyCooldownRemainingMs(item.key) / 1000),
      }));

    const oauthCreds = resolveOAuthClientCredentials();
    return c.json({
      configPath: getDefaultConfigPath(),
      port: stored.port,
      gatewayKeys: stored.gatewayKeys,
      oauthClient: {
        clientId: oauthCreds.clientId || '',
        hasSecret: Boolean(oauthCreds.clientSecret),
      },
      providers: {
        gemini: mapPool(stored.providers.gemini),
        aistudio: mapPool(stored.providers.aistudio),
        geminiOAuth: stored.providers.geminiOAuth.map((acc) => ({
          id: acc.id,
          label: acc.label,
          projectId: acc.projectId || 'auto-detect',
          enabled: acc.enabled,
          cooldownSec: Math.ceil(
            getKeyCooldownRemainingMs(`oauth:${acc.id}`) / 1000,
          ),
        })),
      },
      claudeAliases: stored.claudeAliases,
      freeTierFallbackModels: stored.freeTierFallbackModels,
      logs: getRequestLogs(),
    });
  });

  app.post('/api/admin/keys', async (c) => {
    const body = (await c.req.json()) as {
      provider?: unknown;
      key?: string;
      label?: string;
    };
    if (!isValidProvider(body.provider) || !body.key?.trim()) {
      return c.json({ error: 'Valid provider and key are required.' }, 400);
    }
    addProviderKey(body.provider, body.key, body.label);
    return c.json({ ok: true });
  });

  app.patch('/api/admin/keys/:provider/:id', async (c) => {
    const provider = c.req.param('provider');
    const id = c.req.param('id');
    if (!isValidProvider(provider)) {
      return c.json({ error: 'Invalid provider.' }, 400);
    }
    const body = (await c.req.json()) as { enabled?: boolean };
    toggleProviderKey(provider, id, Boolean(body.enabled));
    return c.json({ ok: true });
  });

  app.delete('/api/admin/keys/:provider/:id', (c) => {
    const provider = c.req.param('provider');
    const id = c.req.param('id');
    if (!isValidProvider(provider)) {
      return c.json({ error: 'Invalid provider.' }, 400);
    }
    removeProviderKey(provider, id);
    return c.json({ ok: true });
  });

  app.post('/api/admin/settings', async (c) => {
    const body = (await c.req.json()) as {
      claudeAliases?: { opus?: string; sonnet?: string; haiku?: string };
      freeTierFallbackModels?: string[];
    };
    const current = readStoredConfig();
    if (body.claudeAliases) {
      current.claudeAliases = {
        opus: body.claudeAliases.opus?.trim() || current.claudeAliases.opus,
        sonnet: body.claudeAliases.sonnet?.trim() || current.claudeAliases.sonnet,
        haiku: body.claudeAliases.haiku?.trim() || current.claudeAliases.haiku,
      };
    }
    if (Array.isArray(body.freeTierFallbackModels) && body.freeTierFallbackModels.length > 0) {
      current.freeTierFallbackModels = body.freeTierFallbackModels;
    }
    writeStoredConfig(current);
    return c.json({ ok: true });
  });

  app.post('/api/admin/gateway-key/rotate', (c) => {
    const current = readStoredConfig();
    const nextKey = `gw-${crypto.randomBytes(18).toString('hex')}`;
    current.gatewayKeys = [nextKey];
    writeStoredConfig(current);
    return c.json({ ok: true, gatewayKey: nextKey });
  });

  app.delete('/api/admin/logs', (c) => {
    clearRequestLogs();
    return c.json({ ok: true });
  });

  app.post('/api/admin/gemini-oauth/import', (c) => {
    const result = importGeminiCliCredsFromFile();
    if (!result.imported) {
      return c.json({ ok: false, error: result.reason }, 400);
    }
    return c.json({ ok: true });
  });

  app.post('/api/admin/gemini-oauth', async (c) => {
    const body = (await c.req.json()) as {
      label?: string;
      refreshToken?: string;
      accessToken?: string;
      clientId?: string;
      clientSecret?: string;
      projectId?: string;
    };
    if (!body.refreshToken?.trim() && !body.accessToken?.trim()) {
      return c.json(
        { error: 'refreshToken or accessToken is required.' },
        400,
      );
    }
    addGeminiOAuthAccount({
      label: body.label?.trim() || 'gemini-cli',
      accessToken: body.accessToken?.trim() || '',
      refreshToken: body.refreshToken?.trim() || '',
      clientId: body.clientId?.trim(),
      clientSecret: body.clientSecret?.trim(),
      projectId: body.projectId?.trim(),
    });
    return c.json({ ok: true });
  });

  app.patch('/api/admin/gemini-oauth/:id', async (c) => {
    const id = c.req.param('id');
    const body = (await c.req.json()) as { enabled?: boolean };
    updateGeminiOAuthAccount(id, { enabled: Boolean(body.enabled) });
    return c.json({ ok: true });
  });

  app.delete('/api/admin/gemini-oauth/:id', (c) => {
    removeGeminiOAuthAccount(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/admin/gemini-oauth/start', async (c) => {
    try {
      const body = (await c.req.json()) as {
        clientId?: string;
        clientSecret?: string;
        label?: string;
      };
      const origin = new URL(c.req.url).origin;
      const result = startGeminiOAuthFlow({
        origin,
        clientId: body.clientId,
        clientSecret: body.clientSecret,
        label: body.label,
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to start OAuth flow.' },
        400,
      );
    }
  });

  app.get('/api/admin/gemini-oauth/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const errParam = c.req.query('error');

    if (errParam) {
      return c.html(
        `<html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px"><h2>Google Sign-In Cancelled</h2><p>${errParam}</p></body></html>`,
        400,
      );
    }
    if (!code) {
      return c.html(
        '<html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px"><h2>Missing code parameter</h2></body></html>',
        400,
      );
    }

    try {
      const result = await completeGeminiOAuthFlow({ input: code, state });
      return c.html(
        `<html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px">
          <h2 style="color:#34d399">Connected: ${result.label}</h2>
          <p>Your Google account has been added to AngTropek. You can close this tab and return to the dashboard.</p>
          <script>if (window.opener) { try { window.opener.postMessage({ type: 'angtropek-oauth-done' }, '*'); } catch {} }</script>
        </body></html>`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Token exchange failed.';
      return c.html(
        `<html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px">
          <h2 style="color:#f87171">OAuth Exchange Failed</h2>
          <p>${msg}</p>
          <p>You can copy the full URL from your browser address bar and paste it into the dashboard form.</p>
        </body></html>`,
        400,
      );
    }
  });

  app.post('/api/admin/gemini-oauth/exchange', async (c) => {
    try {
      const body = (await c.req.json()) as {
        input?: string;
        state?: string;
        label?: string;
        clientId?: string;
        clientSecret?: string;
      };
      if (!body.input?.trim()) {
        return c.json({ error: 'Paste a callback URL, auth code, or JSON.' }, 400);
      }
      const result = await completeGeminiOAuthFlow({
        input: body.input,
        state: body.state,
        label: body.label,
        clientId: body.clientId,
        clientSecret: body.clientSecret,
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'OAuth exchange failed.' },
        400,
      );
    }
  });
}
