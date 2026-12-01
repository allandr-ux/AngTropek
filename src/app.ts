/**
 * Hono application factory wiring authentication, CORS, health checks,
 * and Anthropic, OpenAI, Gemini, and Models routes.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createAuthMiddleware } from './auth.js';
import { loadConfig, type GatewayConfig } from './config.js';
import { registerAnthropicRoutes } from './routes/anthropic.js';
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

  // Unauthenticated health endpoint for Render/Vercel uptime checks
  app.get('/health', (c) => {
    const cfg = getConfig();
    return c.json({
      status: 'ok',
      providers: {
        gemini: cfg.geminiApiKeys.length > 0,
        aistudio: cfg.aistudioApiKeys.length > 0,
      },
    });
  });

  app.get('/', (c) => {
    return c.json({
      name: 'AngTropek AI Gateway',
      endpoints: {
        anthropic: '/v1/messages',
        openai: '/v1/chat/completions',
        gemini: '/v1beta/*',
        models: '/v1/models',
        health: '/health',
      },
    });
  });

  // Protect all API routes with the single gateway key
  const auth = createAuthMiddleware(getConfig);
  app.use('/v1/*', auth);
  app.use('/v1beta/*', auth);
  app.use('/gemini/*', auth);
  app.use('/aistudio/*', auth);

  registerModelsRoutes(app, getConfig);
  registerAnthropicRoutes(app, getConfig);
  registerOpenAIRoutes(app, getConfig);
  registerGeminiRoutes(app, getConfig);

  return app;
}
