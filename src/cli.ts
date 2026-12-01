#!/usr/bin/env node
/**
 * OmniRoute-style CLI entrypoint for AngTropek AI Gateway.
 * Usage:
 *   angtropek [start] [--port 20128]
 *   angtropek key
 *   angtropek path
 */

import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { getDefaultConfigPath, readStoredConfig } from './store.js';

function parsePortArg(args: string[]): number | undefined {
  const idx = args.findIndex((a) => a === '--port' || a === '-p');
  if (idx !== -1 && args[idx + 1]) {
    const parsed = Number(args[idx + 1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function startGatewayServer(overridePort?: number): void {
  const config = loadConfig();
  const port = overridePort ?? config.port;
  const app = createApp(() => loadConfig());

  const server = serve(
    {
      fetch: app.fetch,
      port,
    },
    (info) => {
      const url = `http://localhost:${info.port}`;
      console.log('');
      console.log('  AngTropek AI Gateway (Local OmniRoute Mode)');
      console.log('  -------------------------------------------');
      console.log(`  Dashboard:   ${url}`);
      console.log(`  OpenAI API:  ${url}/v1`);
      console.log(`  Gemini API:  ${url}/v1beta`);
      console.log(`  Gateway Key: ${config.gatewayKeys[0] ?? '(none)'}`);
      console.log(`  Config File: ${getDefaultConfigPath()}`);
      console.log(
        `  Providers:   gemini=${config.geminiApiKeys.length} key(s), aistudio=${config.aistudioApiKeys.length} key(s)`,
      );
      console.log('');
    },
  );

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `\nError: Port ${port} is already in use. Start with a different port:\n  npm start -- --port ${port + 1}\n  or: PORT=${port + 1} npm start\n`,
      );
      process.exit(1);
    }
    throw err;
  });
}

const args = process.argv.slice(2);
const command = args[0] && !args[0].startsWith('-') ? args[0] : 'start';

if (command === 'key') {
  const cfg = readStoredConfig();
  console.log(cfg.gatewayKeys[0] ?? '');
} else if (command === 'path') {
  console.log(getDefaultConfigPath());
} else {
  startGatewayServer(parsePortArg(args));
}
