import express from 'express';
import type { Request, Response } from 'express';
import type { Server } from 'node:http';
import type { ToolDefinition } from '../types.js';

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  createdAt: number;
}

/**
 * MCP Hub — an internal HTTP server bridging tool calls between the LS and external client.
 *
 * - GET /tools — returns registered tools in MCP tools/list schema
 * - POST /call — LS tool call → blocks until resolved, OR returns pre-resolved result immediately
 * - preResolve() — inject tool_result before /call arrives (from Claude Code's tool_result)
 * - resolveCall() — resolve a pending /call (from Claude Code's tool_result)
 *
 * Design:
 *   /call is BLOCKING by default (LS waits for the tool result).
 *   If a pre-resolved result exists (tool_result arrived before /call), return immediately.
 *   If not, /call blocks until resolveCall() is called with the result.
 */
export class McpHub {
  private app: express.Application;
  private server: Server | null = null;
  private port: number;
  private tools: ToolDefinition[] = [];
  private pending = new Map<string, PendingCall>();
  private toolsCacheKey: string | null = null;

  // Pre-resolved results: tool_use_id → {result, error}
  // Populated by preResolve() when tool_result arrives before /call
  private preResolved = new Map<string, { result: unknown; error?: string }>();

  constructor(port: number = 0) {
    this.port = port;
    this.app = express();
    this.app.use(express.json());

    // GET /tools
    this.app.get('/tools', (_req: Request, res: Response) => {
      res.json({
        tools: this.tools.map((t) => ({
          name: t.name,
          description: t.description ?? '',
          inputSchema: t.input_schema,
        })),
        cacheKey: this.toolsCacheKey,
      });
    });

    // POST /call — LS tool call. Blocks until resolved, OR returns pre-resolved result.
    this.app.post('/call', (req: Request, res: Response) => {
      const { name, arguments: args, tool_call_id } = req.body;

      if (!name) {
        res.status(400).json({ error: 'Tool name is required' });
        return;
      }

      const callId = tool_call_id ?? `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      // Check for pre-resolved result (tool_result arrived before /call)
      for (const [toolUseId, data] of this.preResolved) {
        this.preResolved.delete(toolUseId);
        if (data.error) {
          res.json({ result: null, error: data.error, callId });
        } else {
          res.json({ result: data.result ?? null, callId });
        }
        return;
      }

      // No pre-resolved result — block until resolveCall() is called
      const timeout = setTimeout(() => {
        this.pending.delete(callId);
        res.status(504).json({ error: 'Tool call timed out', callId });
      }, 10 * 60 * 1000); // 10 min timeout

      this.pending.set(callId, {
        resolve: (result) => {
          clearTimeout(timeout);
          res.json({ result, callId });
        },
        reject: (error) => {
          clearTimeout(timeout);
          res.status(500).json({ error: error.message, callId });
        },
        timeout,
        createdAt: Date.now(),
      });
    });
  }

  /**
   * Start the internal HTTP server.
   */
  async start(): Promise<number> {
    return new Promise((resolve) => {
      this.server = this.app.listen(this.port, () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve(this.port);
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  /**
   * Update the registered tools list.
   */
  setTools(tools: ToolDefinition[]): void {
    this.tools = tools;
    this.toolsCacheKey = `${Date.now()}_${tools.length}`;
  }

  /**
   * Pre-resolve a tool result before /call arrives.
   * Called when tool_result is received from Claude Code.
   * If /call is already pending, resolve it immediately.
   * Otherwise, store for when /call arrives.
   */
  preResolve(toolUseId: string, result: unknown, error?: string): boolean {
    // Check if there's already a pending /call we can resolve
    // (This happens when /call arrived before tool_result)
    // We can't match by toolUseId directly since /call uses a different ID,
    // so just resolve the first pending call
    for (const [callId, pending] of this.pending) {
      this.pending.delete(callId);
      if (error) {
        pending.reject(new Error(String(error)));
      } else {
        pending.resolve(result ?? null);
      }
      return true;
    }

    // No pending /call — store for later
    this.preResolved.set(toolUseId, { result, error });
    return false;
  }

  /**
   * Resolve a pending tool call by callId.
   * Called when we know the exact callId (from mcp-proxy).
   */
  resolveCall(callId: string, result: unknown, error?: string): boolean {
    const pending = this.pending.get(callId);
    if (!pending) return false;

    this.pending.delete(callId);

    if (error) {
      pending.reject(new Error(String(error)));
    } else {
      pending.resolve(result ?? null);
    }

    return true;
  }

  /**
   * Get the number of pending calls.
   */
  getPendingCount(): number {
    return this.pending.size;
  }

  /**
   * Stop the server.
   */
  stop(): void {
    this.server?.close();
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Server shutting down'));
    }
    this.pending.clear();
    this.preResolved.clear();
  }
}
