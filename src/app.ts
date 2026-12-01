/**
 * Hono application factory wiring authentication, CORS, health checks,
 * and Anthropic, OpenAI, Gemini, and Models routes.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createAuthMiddleware } from './auth.js';
import { loadConfig, type GatewayConfig } from './config.js';
import { registerAnthropicRoutes } from './routes/anthropic.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerGeminiRoutes } from './routes/gemini.js';
import { registerModelsRoutes } from './routes/models.js';
import { registerOpenAIRoutes } from './routes/openai.js';

export function createApp(
  getConfig: () => GatewayConfig = () => loadConfig(),
): Hono {
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'x-api-key',
        'x-goog-api-key',
        'anthropic-version',
        'anthropic-beta',
      ],
    }),
  );

  // Unauthenticated health endpoint for uptime checks
  app.get('/health', (c) => {
    const cfg = getConfig();
    return c.json({
      status: 'ok',
      providers: {
        gemini:
          cfg.geminiApiKeys.length > 0 || cfg.geminiOAuthAccounts.length > 0,
        aistudio: cfg.aistudioApiKeys.length > 0,
      },
    });
  });

  // Local Web Dashboard & admin API
  registerDashboardRoutes(app);

  // Protect all API routes with the single gateway key
  const auth = createAuthMiddleware(getConfig);
  app.use('/v1/*', auth);
  app.use('/v1beta/*', auth);
  app.use('/gemini/*', auth);
  app.use('/aistudio/*', auth);
  app.use('/chat/*', auth);
  app.use('/messages*', auth);
  app.use('/embeddings*', auth);
  app.use('/models*', auth);

  registerModelsRoutes(app, getConfig);
  registerAnthropicRoutes(app, getConfig);
  registerOpenAIRoutes(app, getConfig);
  registerGeminiRoutes(app, getConfig);

  app.notFound((c) =>
    c.json(
      {
        error: {
          type: 'not_found',
          message: `Unknown gateway route: ${c.req.method} ${c.req.path}`,
        },
      },
      404,
    ),
  );

  return app;
}
