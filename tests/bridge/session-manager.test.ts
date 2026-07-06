import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock antigravity-client
vi.mock('antigravity-client', () => ({
  AntigravityClient: {
    launch: vi.fn().mockResolvedValue({
      languageServer: { refreshMcpServers: vi.fn() },
      refreshMcpServers: vi.fn().mockResolvedValue({}),
      startCascade: vi.fn().mockImplementation(async () => ({
        cascadeId: `cascade-${counter++}`,
        on: vi.fn(),
        sendMessage: vi.fn(),
        dispose: vi.fn(),
      })),
      getCascade: vi.fn(),
      resumeCascade: vi.fn().mockImplementation(async (id: string) => ({
        cascadeId: id,
        on: vi.fn(),
        sendMessage: vi.fn(),
        dispose: vi.fn(),
      })),
      dispose: vi.fn(),
      launcher: { stop: vi.fn(), on: vi.fn() },
    }),
  },
}));

let counter = 1;

import { AntigravityBackend } from '../../server/bridge/backend.ts';
import { SessionManager } from '../../server/bridge/session-manager.ts';
import type { Config } from '../../server/config.ts';
import type { ClaudeMessage } from '../../server/types.ts';

const testConfig: Config = {
  port: 8080,
  bodySizeLimit: '200mb',
  sessionMax: 5,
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

describe('SessionManager', () => {
  let backend: AntigravityBackend;
  let manager: SessionManager;

  beforeEach(async () => {
    counter = 1;
    backend = new AntigravityBackend(testConfig);
    await backend.init();
    manager = new SessionManager(testConfig, backend);
  });

  afterEach(() => {
    manager.dispose();
  });

  it('should create a new session for first request', async () => {
    const messages: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
    ];

    const session = await manager.findOrCreate(messages);
    expect(session).toBeDefined();
    expect(session.sessionId).toBe('cascade-1');
    expect(manager.size).toBe(1);
  });

  it('should reuse session when pastTurns match', async () => {
    const messages1: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
    ];
    const session1 = await manager.findOrCreate(messages1);

    // Second turn: send user message + assistant response + new user message
    const messages2: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi!' },
      { role: 'user', content: 'How are you?' },
    ];
    const session2 = await manager.findOrCreate(messages2);

    // Should be the same session
    expect(session2.sessionId).toBe(session1.sessionId);
  });

  it('should create new session when no match', async () => {
    const messages1: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
    ];
    await manager.findOrCreate(messages1);

    // Different conversation
    const messages2: ClaudeMessage[] = [
      { role: 'user', content: 'What is the weather?' },
    ];
    await manager.findOrCreate(messages2);

    expect(manager.size).toBe(2);
  });

  it('should evict LRU session when exceeding max', async () => {
    // Create 5 sessions (max = 5)
    for (let i = 0; i < 5; i++) {
      const messages: ClaudeMessage[] = [
        { role: 'user', content: `Message ${i}` },
      ];
      await manager.findOrCreate(messages);
    }

    expect(manager.size).toBe(5);

    // Create one more to trigger eviction
    const overflowMessages: ClaudeMessage[] = [
      { role: 'user', content: 'Overflow' },
    ];
    await manager.findOrCreate(overflowMessages);

    // Should still be 5 due to eviction
    expect(manager.size).toBe(5);
  });

  it('should find session by cascade ID', async () => {
    const messages: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
    ];
    await manager.findOrCreate(messages);

    const found = manager.findByCascadeId('cascade-1');
    expect(found).toBeDefined();
    expect(found!.sessionId).toBe('cascade-1');
  });

  it('should remove session by cascade ID', async () => {
    const messages: ClaudeMessage[] = [
      { role: 'user', content: 'Hello' },
    ];
    await manager.findOrCreate(messages);

    manager.remove('cascade-1');
    expect(manager.size).toBe(0);
  });

  describe('findByToolUseId', () => {
    it('should find session by registered tool_use_id', async () => {
      const messages: ClaudeMessage[] = [
        { role: 'user', content: 'Hello' },
      ];
      const session = await manager.findOrCreate(messages);

      manager.registerPendingInteraction('toolu_123_abc', session);
      const found = manager.findByToolUseId('toolu_123_abc');
      expect(found).toBeDefined();
      expect(found!.sessionId).toBe(session.sessionId);
    });

    it('should return undefined for unknown tool_use_id', async () => {
      const found = manager.findByToolUseId('toolu_unknown');
      expect(found).toBeUndefined();
    });

    it('should remove entry on clearPendingInteraction', async () => {
      const messages: ClaudeMessage[] = [
        { role: 'user', content: 'Hello' },
      ];
      const session = await manager.findOrCreate(messages);

      manager.registerPendingInteraction('toolu_456_def', session);
      expect(manager.findByToolUseId('toolu_456_def')).toBeDefined();

      manager.clearPendingInteraction('toolu_456_def');
      expect(manager.findByToolUseId('toolu_456_def')).toBeUndefined();
    });

    it('should clean up tool_use_id index on session remove', async () => {
      const messages: ClaudeMessage[] = [
        { role: 'user', content: 'Hello' },
      ];
      const session = await manager.findOrCreate(messages);

      manager.registerPendingInteraction('toolu_789_ghi', session);
      manager.remove('cascade-1');
      expect(manager.findByToolUseId('toolu_789_ghi')).toBeUndefined();
    });

    it('should handle multiple concurrent tool_use_ids across sessions', async () => {
      const session1 = await manager.findOrCreate([{ role: 'user', content: 'A' }]);
      const session2 = await manager.findOrCreate([{ role: 'user', content: 'B' }]);

      manager.registerPendingInteraction('toolu_A_111', session1);
      manager.registerPendingInteraction('toolu_B_222', session2);

      expect(manager.findByToolUseId('toolu_A_111')!.sessionId).toBe(session1.sessionId);
      expect(manager.findByToolUseId('toolu_B_222')!.sessionId).toBe(session2.sessionId);

      manager.clearPendingInteraction('toolu_A_111');
      expect(manager.findByToolUseId('toolu_A_111')).toBeUndefined();
      expect(manager.findByToolUseId('toolu_B_222')).toBeDefined();
    });
  });
});
