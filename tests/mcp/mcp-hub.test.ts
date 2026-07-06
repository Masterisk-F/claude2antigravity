import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { McpHub } from '../../server/mcp/mcp-hub.ts';
import type { ToolDefinition } from '../../server/types.ts';

describe('McpHub', () => {
  let hub: McpHub;

  beforeEach(async () => {
    hub = new McpHub(0);
    await hub.start();
  });

  afterEach(() => {
    hub.stop();
  });

  it('should start on a random port', () => {
    expect(hub.getPort()).toBeGreaterThan(0);
  });

  it('should register and expose tools', async () => {
    const tools: ToolDefinition[] = [
      {
        name: 'read_file',
        description: 'Read a file',
        input_schema: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ];

    hub.setTools(tools);

    const response = await fetch(`http://localhost:${hub.getPort()}/tools`);
    const data = await response.json();

    expect(data.tools).toHaveLength(1);
    expect(data.tools[0].name).toBe('read_file');
  });

  it('should return pre-resolved result immediately on /call', async () => {
    hub.preResolve('toolu_abc_123', 'file contents here');

    const port = hub.getPort();
    const response = await fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'read_file',
        arguments: { path: '/tmp/x' },
        tool_call_id: 'mcp_001',
      }),
    });

    const data = await response.json();
    expect(data.result).toBe('file contents here');
    expect(data.callId).toBe('mcp_001');
  });

  it('should block /call until resolveCall is called', async () => {
    const port = hub.getPort();

    // Start /call in background (it will block)
    const callPromise = fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'read_file',
        arguments: { path: '/tmp/x' },
        tool_call_id: 'mcp_002',
      }),
    });

    // Wait for it to register
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.getPendingCount()).toBe(1);

    // Resolve it
    const resolved = hub.resolveCall('mcp_002', 'resolved content');
    expect(resolved).toBe(true);

    // Now the call should return
    const response = await callPromise;
    const data = await response.json();
    expect(data.result).toBe('resolved content');
    expect(hub.getPendingCount()).toBe(0);
  });

  it('should resolve pending /call via preResolve', async () => {
    const port = hub.getPort();

    // Start /call in background (it will block)
    const callPromise = fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'bash',
        arguments: { command: 'ls' },
        tool_call_id: 'mcp_003',
      }),
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(hub.getPendingCount()).toBe(1);

    // preResolve resolves the first pending call
    const resolved = hub.preResolve('toolu_xyz', 'file1\nfile2');
    expect(resolved).toBe(true);

    const response = await callPromise;
    const data = await response.json();
    expect(data.result).toBe('file1\nfile2');
    expect(hub.getPendingCount()).toBe(0);
  });

  it('should reject POST /call without name', async () => {
    const port = hub.getPort();
    const response = await fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
  });

  it('should handle multiple pre-resolve then /call', async () => {
    hub.preResolve('toolu_aaa', 'result_aaa');
    hub.preResolve('toolu_bbb', 'result_bbb');

    const port = hub.getPort();

    // First /call gets first pre-resolved result
    const res1 = await fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'tool_a', arguments: {}, tool_call_id: 'mcp_a' }),
    });
    const data1 = await res1.json();
    expect(data1.result).not.toBeNull();

    // Second /call gets second pre-resolved result
    const res2 = await fetch(`http://localhost:${port}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'tool_b', arguments: {}, tool_call_id: 'mcp_b' }),
    });
    const data2 = await res2.json();
    expect(data2.result).not.toBeNull();
  });

  it('should report pending count', () => {
    expect(hub.getPendingCount()).toBe(0);
  });
});
