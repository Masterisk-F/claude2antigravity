import { describe, it, expect, vi } from 'vitest';

// Mock antigravity-client
vi.mock('antigravity-client', () => ({
  AntigravityClient: {
    launch: vi.fn().mockResolvedValue({
      languageServer: {
        refreshMcpServers: vi.fn().mockResolvedValue({}),
      },
      refreshMcpServers: vi.fn().mockResolvedValue({}),
      startCascade: vi.fn().mockResolvedValue({
        cascadeId: 'test-cascade-1',
        on: vi.fn(),
        sendMessage: vi.fn().mockResolvedValue({}),
        dispose: vi.fn(),
      }),
      dispose: vi.fn(),
      launcher: {
        stop: vi.fn(),
        on: vi.fn(),
      },
    }),
    connect: vi.fn(),
  },
}));

import { AntigravityBackend } from '../../server/bridge/backend.ts';
import type { Config } from '../../server/config.ts';

const testConfig: Config = {
  port: 8080,
  bodySizeLimit: '200mb',
  sessionMax: 32,
  sessionTtlMs: 3600000,
  sessionPurgeIntervalMs: 300000,
  lsMode: 'launch',
  lsWorkspace: '/tmp/c2g-test',
  mcpHubPort: 0,
  mcpPollIntervalMs: 1000,
  toolCallTimeoutMs: 600000,
  toolCallBufferSize: 100,
  toolCallBufferMs: 100,
};

describe('AntigravityBackend', () => {
  it('should initialize and call launch', async () => {
    const backend = new AntigravityBackend(testConfig);
    await backend.init();

    const { AntigravityClient } = await import('antigravity-client');
    expect(AntigravityClient.launch).toHaveBeenCalledWith(
      expect.objectContaining({ workspacePath: '/tmp/c2g-test' })
    );
  });

  it('should start a new cascade', async () => {
    const backend = new AntigravityBackend(testConfig);
    await backend.init();

    const cascade = await backend.startCascade();
    expect(cascade).toBeDefined();
    expect(cascade.cascadeId).toBe('test-cascade-1');
  });

  it('should get cascade by id', async () => {
    const backend = new AntigravityBackend(testConfig);
    await backend.init();
    await backend.startCascade();

    const cascade = backend.getCascade('test-cascade-1');
    expect(cascade).toBeDefined();
  });

  it('should dispose resources', async () => {
    const backend = new AntigravityBackend(testConfig);
    await backend.init();

    const { AntigravityClient } = await import('antigravity-client');
    const mockClient = await AntigravityClient.launch();

    await backend.dispose();
    expect(mockClient.dispose).toHaveBeenCalled();
    expect(mockClient.launcher.stop).toHaveBeenCalled();
  });

  it('should return 503 when not initialized', async () => {
    const backend = new AntigravityBackend(testConfig);
    expect(backend.isReady()).toBe(false);
  });

  it('should be ready after initialization', async () => {
    const backend = new AntigravityBackend(testConfig);
    await backend.init();
    expect(backend.isReady()).toBe(true);
  });
});
