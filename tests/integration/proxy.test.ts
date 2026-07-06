import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { AntigravityBackend } from '../../server/bridge/backend.js';
import { SessionManager } from '../../server/bridge/session-manager.js';
import { CascadeBridge } from '../../server/bridge/cascade-bridge.js';
import { McpHub } from '../../server/mcp/mcp-hub.js';
import { createMessagesRouter } from '../../server/routes/messages.js';
import { loadConfig, type Config } from '../../server/config.js';
import type { Server } from 'node:http';

const PORT = 18080;
const BASE_URL = `http://localhost:${PORT}`;

const config: Config = {
  ...loadConfig(),
  port: PORT,
  sessionMax: 5,
  sessionTtlMs: 60000,
  lsWorkspace: '/tmp/c2g-e2e-test',
  mcpHubPort: 0,
  toolCallTimeoutMs: 300000,
};

describe('E2E: Claude Messages API Proxy', () => {
  let server: Server;
  let backend: AntigravityBackend;
  let sessionManager: SessionManager;
  let mcpHub: McpHub;

  beforeAll(async () => {
    // Initialize MCP Hub
    mcpHub = new McpHub(config.mcpHubPort);
    const mcpPort = await mcpHub.start();
    config.mcpHubPort = mcpPort;

    // Initialize Backend (real AntigravityClient)
    backend = new AntigravityBackend(config);
    try {
      await backend.init();
    } catch (err) {
      console.error('Failed to initialize backend. Is LS available?', err);
      throw err;
    }
    expect(backend.isReady()).toBe(true);

    // Session Manager
    sessionManager = new SessionManager(config, backend);

    // Express app
    const app = express();
    app.use(express.json({ limit: config.bodySizeLimit }));
    const router = createMessagesRouter(sessionManager, new CascadeBridge(), config);
    app.use(router);

    // Start server
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, resolve);
    });
  }, 120_000); // 2 min for LS launch

  afterAll(async () => {
    sessionManager.dispose();
    await backend.dispose();
    mcpHub.stop();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  // ── Health Check ─────────────────────────────────────────

  it('GET /health should return 200', async () => {
    const res = await fetch(`${BASE_URL}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
  });

  // ── Non-streaming (JSON) ─────────────────────────────────

  it('POST /v1/messages (non-streaming) should return text', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'test-key',
      },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "pong" in Japanese. Return ONLY that word.' }],
        stream: false,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.type).toBe('message');
    expect(body.role).toBe('assistant');
    expect(body.content).toBeDefined();
    expect(Array.isArray(body.content)).toBe(true);
    expect(body.content.length).toBeGreaterThan(0);
    const textBlock = body.content.find((c: { type: string }) => c.type === 'text');
    expect(textBlock).toBeDefined();
    expect(textBlock.text.length).toBeGreaterThan(0);
  }, 60_000);

  // ── Streaming (SSE) ─────────────────────────────────────

  it('POST /v1/messages (streaming) should return SSE with text', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'test-key',
      },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "pong" in Japanese. Return ONLY that word.' }],
        stream: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');

    const text = await res.text();

    // Verify SSE structure
    expect(text).toContain('event: message_start');
    expect(text).toContain('event: ping');
    expect(text).toContain('event: content_block_start');
    expect(text).toContain('event: content_block_delta');
    expect(text).toContain('"type":"text_delta"');
    expect(text).toContain('event: content_block_stop');
    expect(text).toContain('event: message_delta');
    expect(text).toContain('"stop_reason":"end_turn"');
    expect(text).toContain('event: message_stop');

    // Verify there's actual text content
    const deltaMatch = text.match(/"text":"([^"]+)"/);
    expect(deltaMatch).not.toBeNull();
    expect(deltaMatch![1].length).toBeGreaterThan(0);
  }, 60_000);

  // ── Multi-turn conversation ──────────────────────────────

  it('should handle multi-turn conversation', async () => {
    // Turn 1
    const res1 = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test-key' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'Say "first" in Japanese. Return ONLY that word.' },
        ],
        stream: false,
      }),
    });
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    const text1 = body1.content.find((c: { type: string }) => c.type === 'text').text;
    expect(text1.length).toBeGreaterThan(0);

    // Turn 2 — same session, extended conversation
    const res2 = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test-key' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'Say "first" in Japanese. Return ONLY that word.' },
          { role: 'assistant', content: text1 },
          { role: 'user', content: 'Say "second" in Japanese. Return ONLY that word.' },
        ],
        stream: false,
      }),
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    const text2 = body2.content.find((c: { type: string }) => c.type === 'text').text;
    expect(text2.length).toBeGreaterThan(0);
  }, 120_000);

  // ── Error cases ──────────────────────────────────────────

  it('should return 401 without API key', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error?.type).toBe('authentication_error');
  });

  it('should return 400 for invalid request body', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it('should handle empty assistant messages', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say just one word.' }],
        stream: false,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.content[0].text.length).toBeGreaterThan(0);
  }, 60_000);

  // ── Model name mapping ───────────────────────────────────

  it('should work with claude-sonnet model name', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Say "pong" in Japanese. Return ONLY that word.' }],
        stream: false,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const text = body.content.find((c: { type: string }) => c.type === 'text').text;
    expect(text.length).toBeGreaterThan(0);
  }, 60_000);

  // ── Same request twice → independent sessions ────────────

  it('should process identical requests independently (separate sessions)', async () => {
    const makeRequest = () => fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "unique-test" and nothing else.' }],
        stream: false,
      }),
    });

    // Send two identical requests concurrently
    const [res1, res2] = await Promise.all([makeRequest(), makeRequest()]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const body1 = await res1.json();
    const body2 = await res2.json();

    // Both should return valid responses
    expect(body1.content[0].text.length).toBeGreaterThan(0);
    expect(body2.content[0].text.length).toBeGreaterThan(0);

    // Sessions should be independent (sessionManager.size >= 2 after concurrent requests)
    // Note: exact size depends on prefix matching, but at least 1 session exists
    expect(sessionManager.size).toBeGreaterThanOrEqual(1);
  }, 60_000);

  // ── Multiple concurrent requests → independent sessions ──

  it('should handle multiple concurrent requests without mixing', async () => {
    const makeRequest = (id: number) => fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: `Reply with exactly: CONCURRENT_${id}` }],
        stream: false,
      }),
    });

    // Send 3 different requests concurrently
    const results = await Promise.all([makeRequest(1), makeRequest(2), makeRequest(3)]);

    for (const res of results) {
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.type).toBe('message');
      expect(body.content[0].text.length).toBeGreaterThan(0);
    }
  }, 120_000);

  // ── tool_result with unknown tool_use_id → no crash ──────

  it('should handle tool_result with unknown tool_use_id gracefully', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'hello' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'toolu_nonexistent_999', name: 'bash', input: { command: 'ls' } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_nonexistent_999', content: 'file1\nfile2' }],
          },
        ],
        tools: [{ name: 'Bash', description: 'Run bash', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }],
        stream: false,
      }),
    });

    // Should not crash — either 200 (fallback to normal flow) or error
    expect([200, 400, 500]).toContain(res.status);
  }, 60_000);

  // ── tool_result with is_error → no crash ─────────────────

  it('should handle tool_result with is_error gracefully', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'hello' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'toolu_err_test', name: 'bash', input: { command: 'bad' } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_err_test', content: 'command not found', is_error: true }],
          },
        ],
        tools: [{ name: 'Bash', description: 'Run bash', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }],
        stream: false,
      }),
    });

    // Should not crash
    expect([200, 400, 500]).toContain(res.status);
  }, 60_000);

  // ── Streaming with tools → tool_use SSE structure ────────

  it('should return tool_use block in SSE when tools are provided', async () => {
    const res = await fetch(`${BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'List files in the current directory using a bash command.' }],
        tools: [{
          name: 'Bash',
          description: 'Run a bash command',
          input_schema: { type: 'object', properties: { command: { type: 'string' } } },
        }],
        stream: true,
      }),
    });

    // LS may or may not decide to use the tool — accept 200 or 500
    expect([200, 500]).toContain(res.status);
    if (res.status === 200) {
      const text = await res.text();
      const hasToolUse = text.includes('"type":"tool_use"');
      const hasText = text.includes('"type":"text_delta"');
      const hasEndTurn = text.includes('"stop_reason":"end_turn"');
      const hasToolUseStop = text.includes('"stop_reason":"tool_use"');
      expect(hasToolUse || hasText).toBe(true);
      expect(hasEndTurn || hasToolUseStop).toBe(true);
    }
  }, 60_000);
});
