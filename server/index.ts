import express from 'express';
import { loadConfig, type Config } from './config.js';
import { AntigravityBackend } from './bridge/backend.js';
import { SessionManager } from './bridge/session-manager.js';
import { CascadeBridge } from './bridge/cascade-bridge.js';
import { McpHub } from './mcp/mcp-hub.js';
import { createMessagesRouter } from './routes/messages.js';

export async function main(config?: Config): Promise<{
  app: express.Application;
  backend: AntigravityBackend;
  sessionManager: SessionManager;
  mcpHub: McpHub;
}> {
  const cfg = config ?? loadConfig();

  // Initialize MCP Hub (tool call bridge)
  const mcpHub = new McpHub(cfg.mcpHubPort);
  const mcpPort = await mcpHub.start();
  cfg.mcpHubPort = mcpPort;

  // Initialize Antigravity Backend
  const backend = new AntigravityBackend(cfg);
  await backend.init();

  // Initialize Session Manager
  const sessionManager = new SessionManager(cfg, backend);

  // Initialize Cascade Bridge
  const cascadeBridge = new CascadeBridge();

  // Create Express app
  const app = express();
  app.use(express.json({ limit: cfg.bodySizeLimit }));

  // Register routes
  const router = createMessagesRouter(sessionManager, cascadeBridge, cfg, mcpHub);
  app.use(router);

  // Graceful shutdown
  const shutdown = async () => {
    sessionManager.dispose();
    await backend.dispose();
    mcpHub.stop();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // Start server
  app.listen(cfg.port, () => {
    console.log(`Claude2Antigravity proxy listening on port ${cfg.port}`);
  });

  return { app, backend, sessionManager, mcpHub };
}

// Run if this is the entry point
const isMain = process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isMain) {
  main().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
