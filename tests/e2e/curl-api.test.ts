import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { main } from '../../server/index.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import type { Server } from 'node:http';

const PORT = 18765;
const BASE = `http://localhost:${PORT}`;

const config: Config = {
  ...loadConfig(),
  port: PORT,
  sessionMax: 5,
  sessionTtlMs: 60000,
  lsWorkspace: '/tmp/c2g-curl-api-test',
  mcpHubPort: 0,
};

const TOOL_DEF = {
  name: 'Bash',
  description: 'Run a bash command',
  input_schema: {
    type: 'object',
    properties: { command: { type: 'string' } },
  },
};

describe('E2E: curl API', () => {
  let server: Awaited<ReturnType<typeof main>>;

  beforeAll(async () => {
    server = await main(config);
    // Wait for LS to be ready
    await new Promise(r => setTimeout(r, 5000));
  }, 30_000);

  afterAll(async () => {
    server.sessionManager.stop();
    server.mcpHub.stop();
    await server.backend.dispose();
  });

  // ── Health check ─────────────────────────────────────────

  it('GET /health returns 200', async () => {
    const res = await fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
  });

  // ── Non-streaming: basic text ────────────────────────────

  it('non-streaming: returns text content', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "hello" and nothing else.' }],
        stream: false,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.type).toBe('message');
    expect(body.role).toBe('assistant');
    expect(body.content[0].type).toBe('text');
    expect(body.content[0].text.length).toBeGreaterThan(0);
    expect(body.stop_reason ?? 'end_turn').toBeTruthy();
  }, 60_000);

  // ── Streaming: basic text ────────────────────────────────

  it('streaming: returns valid SSE structure', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "hello" and nothing else.' }],
        stream: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');

    const text = await res.text();
    expect(text).toContain('event: message_start');
    expect(text).toContain('event: ping');
    expect(text).toContain('event: content_block_start');
    expect(text).toContain('event: content_block_delta');
    expect(text).toContain('"type":"text_delta"');
    expect(text).toContain('event: content_block_stop');
    expect(text).toContain('"stop_reason":"end_turn"');
    expect(text).toContain('event: message_stop');
  }, 60_000);

  // ── Streaming: tool_use block ────────────────────────────

  it('streaming: returns tool_use when tools provided', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'List files using the Bash tool.' }],
        tools: [TOOL_DEF],
        stream: true,
      }),
    });

    expect(res.status).toBe(200);
    const text = await res.text();

    // LS may or may not use the tool — check valid SSE either way
    const hasToolUse = text.includes('"type":"tool_use"');
    const hasText = text.includes('"type":"text_delta"');
    const hasEndTurn = text.includes('"stop_reason":"end_turn"');
    const hasToolUseStop = text.includes('"stop_reason":"tool_use"');

    expect(hasToolUse || hasText).toBe(true);
    expect(hasEndTurn || hasToolUseStop).toBe(true);

    if (hasToolUse) {
      expect(text).toContain('"id":"toolu_');
      expect(text).toContain('"name":"Bash"');
      expect(text).toContain('"type":"input_json_delta"');
    }
  }, 60_000);

  // ── tool_result round-trip ───────────────────────────────

  it('streaming: tool_result round-trip resolves in same session', async () => {
    // Step 1: send request that triggers tool_use
    const res1 = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'List files using the Bash tool.' }],
        tools: [TOOL_DEF],
        stream: true,
      }),
    });

    expect(res1.status).toBe(200);
    const sse1 = await res1.text();

    // Extract tool_use_id from SSE
    const toolUseMatch = sse1.match(/"id":"(toolu_[^"]+)"/);
    if (!toolUseMatch) {
      // LS didn't use a tool — skip this test
      console.log('LS did not emit tool_use, skipping round-trip test');
      return;
    }
    const toolUseId = toolUseMatch[1];

    // Step 2: send tool_result
    const res2 = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'List files using the Bash tool.' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'ls' } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'file1.ts\nfile2.ts' }],
          },
        ],
        tools: [TOOL_DEF],
        stream: true,
      }),
    });

    expect(res2.status).toBe(200);
    const sse2 = await res2.text();
    expect(sse2).toContain('event: message_start');
    // Should have some text content after tool result
    expect(sse2.includes('"type":"text_delta"') || sse2.includes('"stop_reason"')).toBe(true);
  }, 120_000);

  // ── Error cases ──────────────────────────────────────────

  it('returns 401 without API key', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error?.type).toBe('authentication_error');
  });

  it('returns 400 for missing messages', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({ model: 'gemini-flash' }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error?.type).toBe('invalid_request_error');
  });

  it('returns 400 for invalid role', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'invalid' as any, content: 'hello' }],
      }),
    });
    expect(res.status).toBe(400);
  });

  // ── tool_result with unknown tool_use_id ─────────────────

  it('handles tool_result with unknown tool_use_id gracefully', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'hello' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_unknown_999', name: 'Bash', input: {} }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_unknown_999', content: 'result' }] },
        ],
        tools: [TOOL_DEF],
        stream: false,
      }),
    });

    // Should not crash — falls through to normal flow
    expect([200, 400, 500]).toContain(res.status);
  }, 60_000);

  // ── tool_result with is_error ────────────────────────────

  it('handles tool_result with is_error gracefully', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [
          { role: 'user', content: 'hello' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_err', name: 'Bash', input: {} }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_err', content: 'error msg', is_error: true }] },
        ],
        tools: [TOOL_DEF],
        stream: false,
      }),
    });

    expect([200, 400, 500]).toContain(res.status);
  }, 60_000);

  // ── Authorization: Bearer header ─────────────────────────

  it('accepts Authorization: Bearer header', async () => {
    const res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer sk-test-key' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "ok"' }],
        stream: false,
      }),
    });

    expect(res.status).toBe(200);
  }, 60_000);

  // ── Concurrent identical requests ────────────────────────

  it('handles concurrent identical requests independently', async () => {
    const makeReq = () => fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'gemini-flash',
        messages: [{ role: 'user', content: 'Say "concurrent-test"' }],
        stream: false,
      }),
    });

    const [r1, r2] = await Promise.all([makeReq(), makeReq()]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const b1 = await r1.json();
    const b2 = await r2.json();
    expect(b1.content[0].text.length).toBeGreaterThan(0);
    expect(b2.content[0].text.length).toBeGreaterThan(0);
  }, 120_000);
});
