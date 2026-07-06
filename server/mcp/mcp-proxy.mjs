#!/usr/bin/env node

/**
 * mcp-proxy.mjs — stdio ↔ HTTP bridge for the Antigravity Language Server.
 *
 * Spawned by the LS as an MCP server subprocess (via .mcp.json).
 * Translates JSON-RPC on stdin/stdout to HTTP requests to McpHub.
 *
 * Usage:
 *   node mcp-proxy.mjs http://localhost:PORT
 */

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

// Accept either positional arg or --hub-port flag
let MCP_HUB_URL = process.argv[2];
if (MCP_HUB_URL === '--hub-port') {
  MCP_HUB_URL = `http://localhost:${process.argv[3]}`;
}
if (!MCP_HUB_URL || MCP_HUB_URL.startsWith('--')) {
  console.error('Usage: mcp-proxy.mjs <mcp-hub-url> | mcp-proxy.mjs --hub-port <port>');
  process.exit(1);
}

let toolsCache = '';
let toolsCacheKey = '';
const POLL_INTERVAL = parseInt(process.env.MCP_POLL_INTERVAL_MS ?? '1000', 10);

// ── Helpers ──────────────────────────────────────────────────

function sendJsonRpc(msg) {
  const line = JSON.stringify(msg);
  process.stdout.write(line + '\n');
}

function parseJsonRpc(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// ── MCP Hub communication ────────────────────────────────────

async function fetchTools() {
  try {
    const res = await fetch(`${MCP_HUB_URL}/tools`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function callTool(name, args, toolCallId) {
  const res = await fetch(`${MCP_HUB_URL}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      arguments: args ?? {},
      tool_call_id: toolCallId,
    }),
  });
  return await res.json();
}

// ── Polling loop — check for tool list changes ────────────────

async function pollTools() {
  while (true) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL));
    try {
      const data = await fetchTools();
      if (data && data.cacheKey && data.cacheKey !== toolsCacheKey) {
        toolsCacheKey = data.cacheKey;
        toolsCache = JSON.stringify(data.tools ?? []);
        // Notify LS that tools changed
        sendJsonRpc({
          jsonrpc: '2.0',
          method: 'notifications/tools/list_changed',
          params: {},
        });
      }
    } catch {
      // Silently retry on next poll
    }
  }
}

// ── Main loop — read JSON-RPC from stdin ─────────────────────

const decoder = new TextDecoder();
let buffer = '';

process.stdin.on('data', (chunk) => {
  buffer += decoder.decode(chunk, { stream: true });
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? ''; // Keep incomplete line in buffer

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const msg = parseJsonRpc(trimmed);
    if (!msg || !msg.method) continue;

    handleMessage(msg).catch((err) => {
      console.error('mcp-proxy error:', err);
    });
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});

async function handleMessage(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize': {
      // Respond to the initialize handshake
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'c2g-proxy',
            version: '0.1.0',
          },
        },
      });
      // Start polling after initialization
      pollTools().catch(() => {});
      break;
    }

    case 'tools/list': {
      const data = await fetchTools();
      const tools = data?.tools ?? [];
      toolsCache = JSON.stringify(tools);
      toolsCacheKey = data?.cacheKey ?? '';
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { tools },
      });
      break;
    }

    case 'tools/call': {
      const { name, arguments: args } = params ?? {};
      const callId = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      try {
        const result = await callTool(name, args, callId);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: typeof result.result === 'string' ? result.result : JSON.stringify(result.result ?? {}),
              },
            ],
          },
        });
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: err.message ?? 'Tool call failed',
          },
        });
      }
      break;
    }

    case 'notifications/initialized': {
      // No response needed
      break;
    }

    default: {
      // Unknown method — return error
      if (id) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Method not found: ${method}`,
          },
        });
      }
      break;
    }
  }
}

// Signal ready
process.stderr.write('mcp-proxy: started\n');
