import { AntigravityClient, type Cascade } from 'antigravity-client';
import type { Config } from '../config.ts';
import { ServiceUnavailableError } from '../errors.ts';
import { RefreshMcpServersRequest } from 'antigravity-client/dist/src/gen/exa/language_server_pb/language_server_pb.js';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

/**
 * Manages the AntigravityClient lifecycle.
 */
export class AntigravityBackend {
  private client: (AntigravityClient & { launcher: { stop: () => void; workspaceId?: string } }) | null = null;
  private config: Config;
  private ready = false;
  private cascades = new Map<string, Cascade>();

  constructor(config: Config) {
    this.config = config;
  }

  async init(): Promise<void> {
    if (this.config.lsMode === 'connect') {
      throw new Error('connect mode is not yet implemented');
    }

    // Ensure workspace directory exists
    fs.mkdirSync(this.config.lsWorkspace, { recursive: true });

    // Write .mcp.json BEFORE launching LS so it discovers the proxy on startup
    await this.writeMcpJson();

    // Launch standalone LS
    const client = await AntigravityClient.launch({
      workspacePath: this.config.lsWorkspace,
    });

    this.client = client as AntigravityClient & { launcher: { stop: () => void; workspaceId?: string } };

    // Also write mcp_config.json to gemini config directory (fallback path LS may look at)
    await this.writeGeminiMcpConfig();

    // Refresh MCP server list so LS picks up the proxy
    await this.refreshMcpProxy();

    this.ready = true;
  }

  getClient(): AntigravityClient | null {
    return this.client ?? null;
  }

  isReady(): boolean {
    return this.ready;
  }

  async startCascade(): Promise<Cascade> {
    if (!this.client) {
      throw new ServiceUnavailableError('Language Server is not connected');
    }

    const cascade = await this.client.startCascade();
    this.cascades.set(cascade.cascadeId, cascade);
    return cascade;
  }

  getCascade(cascadeId: string): Cascade | undefined {
    return this.cascades.get(cascadeId);
  }

  async resumeCascade(cascadeId: string): Promise<Cascade> {
    if (!this.client) {
      throw new ServiceUnavailableError('Language Server is not connected');
    }

    const cascade = await this.client.resumeCascade(cascadeId);
    this.cascades.set(cascadeId, cascade);
    return cascade;
  }

  async dispose(): Promise<void> {
    for (const [id, cascade] of this.cascades) {
      try { cascade.dispose(); } catch { /* ignore */ }
    }
    this.cascades.clear();

    if (this.client) {
      this.client.dispose();
      this.client.launcher.stop();
      this.client = null;
    }

    this.ready = false;
  }

  /**
   * Write .mcp.json to the LS workspace so it discovers the MCP proxy.
   * Must be called BEFORE LS launch.
   */
  private async writeMcpJson(): Promise<void> {
    const mcpConfig = {
      mcpServers: {
        'c2g-proxy': {
          command: process.execPath,
          args: [
            path.resolve(import.meta.dirname ?? __dirname, '../mcp/mcp-proxy.mjs'),
            '--hub-port',
            String(this.config.mcpHubPort),
          ],
        },
      },
    };

    const mcpJsonPath = path.join(this.config.lsWorkspace, '.mcp.json');
    fs.writeFileSync(mcpJsonPath, JSON.stringify(mcpConfig, null, 2));
  }

  /**
   * Write mcp_config.json to gemini config directory as a fallback.
   * Some LS versions look here instead of .mcp.json.
   */
  private async writeGeminiMcpConfig(): Promise<void> {
    if (!this.client) return;
    const workspaceId = (this.client as any).launcher?.workspaceId;
    if (!workspaceId) return;

    const geminiDir = path.join(tmpdir(), `gemini_${workspaceId}`);
    const configDir = path.join(geminiDir, 'config');
    try {
      fs.mkdirSync(configDir, { recursive: true });
      const mcpConfig = {
        mcpServers: {
          'c2g-proxy': {
            command: process.execPath,
            args: [
              path.resolve(import.meta.dirname ?? __dirname, '../mcp/mcp-proxy.mjs'),
              '--hub-port',
              String(this.config.mcpHubPort),
            ],
          },
        },
      };
      fs.writeFileSync(path.join(configDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2));
    } catch { /* best-effort */ }
  }

  /**
   * Register the MCP proxy with the LS and ensure tools are loaded.
   * Uses the raw lsClient (not the facade) to pass explicit serverName.
   */
  private async refreshMcpProxy(): Promise<void> {
    if (!this.client) return;

    // First refresh: tell LS about the proxy server
    try {
      await (this.client as any).lsClient.refreshMcpServers(
        new RefreshMcpServersRequest({ shallow: false, serverName: 'c2g-proxy' }),
      );
    } catch (err) {
      console.warn('[Backend] Initial MCP refresh failed (non-fatal):', err);
      return;
    }

    // Wait a tick for the proxy subprocess to start and fetch tools
    await new Promise(r => setTimeout(r, 2000));

    // Second refresh after proxy has had time to start
    try {
      await (this.client as any).lsClient.refreshMcpServers(
        new RefreshMcpServersRequest({ shallow: false, serverName: 'c2g-proxy' }),
      );
      console.error('[Backend] MCP proxy registered with LS');
    } catch (err) {
      console.warn('[Backend] Second MCP refresh failed (non-fatal):', err);
    }
  }
}
