/**
 * Node.js server entrypoint for local development and Render Web Service hosting.
 */

import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = createApp(() => loadConfig());

serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(`AngTropek AI Gateway listening on http://0.0.0.0:${info.port}`);
  },
);
