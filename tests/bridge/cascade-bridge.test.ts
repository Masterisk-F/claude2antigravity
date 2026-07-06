import { describe, it, expect, vi } from 'vitest';
import { CascadeBridge } from '../../server/bridge/cascade-bridge.ts';
import type { SessionContext } from '../../server/types.ts';

function createMockCascade() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const sendUserCascadeMessageSpy = vi.fn().mockResolvedValue({});

  return {
    cascadeId: 'test-cascade-1',
    apiKey: 'test-api-key',
    modelResolver: vi.fn().mockResolvedValue(1),
    lsClient: {
      sendUserCascadeMessage: sendUserCascadeMessageSpy,
    },
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(cb);
    }),
    off: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const arr = listeners.get(event);
      if (arr) {
        const idx = arr.indexOf(cb);
        if (idx >= 0) arr.splice(idx, 1);
      }
    }),
    removeAllListeners: vi.fn((event?: string) => {
      if (event) {
        listeners.delete(event);
      } else {
        listeners.clear();
      }
    }),
    sendMessage: vi.fn().mockResolvedValue({}),
    sendInteraction: vi.fn().mockResolvedValue({}),
    dispose: vi.fn(),
    _emit(event: string, data: unknown) {
      const arr = listeners.get(event);
      if (arr) arr.slice().forEach((cb) => cb(data));
    },
  };
}

function createSession(cascade: ReturnType<typeof createMockCascade>): SessionContext {
  return {
    sessionId: 'test', cascade: cascade as never, pastTurns: [],
    pendingInteraction: null, webSearchState: { requests: 0, pendingCitations: [] },
    lastUsed: Date.now(), createdAt: Date.now(),
  };
}

function mcpInteraction(toolName: string, args: Record<string, unknown> = {}, opts: { stepIndex?: number } = {}) {
  return {
    type: 'mcp',
    description: `MCP Tool: ${toolName}`,
    stepIndex: opts.stepIndex ?? 0,
    step: {
      value: {
        toolCall: {
          name: toolName,
          argumentsJson: JSON.stringify(args),
        },
      },
    },
    approve: vi.fn().mockResolvedValue(undefined),
    deny: vi.fn().mockResolvedValue(undefined),
  };
}

describe('CascadeBridge', () => {
  it('should yield text then turn_end', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => { cascade._emit('text', { delta: 'Hello ' }); }, 5);
    setTimeout(() => { cascade._emit('text', { delta: 'world!' }); }, 10);
    setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 15);

    const results: string[] = [];
    const gen = bridge.handleRequest(session, 'Hello', 'test-model');
    for await (const msg of gen) {
      if (msg.type === 'stream_event') results.push(msg.content);
      if (msg.type === 'turn_end') break;
    }

    expect(results.join('')).toBe('Hello world!');
    expect(cascade.lsClient.sendUserCascadeMessage).toHaveBeenCalled();
    expect(cascade.sendMessage).not.toHaveBeenCalled();
  });

  it('should inject customAgentSpec with subagents+tool config disabled', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 5);

    const gen = bridge.handleRequest(session, 'Hello', 'test-model');
    for await (const _ of gen) { /* drain */ }

    expect(cascade.lsClient.sendUserCascadeMessage).toHaveBeenCalledTimes(1);
    const req = cascade.lsClient.sendUserCascadeMessage.mock.calls[0][0];

    // customAgentSpec should be present
    expect(req.customAgentSpec).toBeDefined();

    // promptSectionCustomization should remove 'subagents' and 'messaging'
    const psc = req.customAgentSpec.promptSectionCustomization;
    expect(psc).toBeDefined();
    expect(psc.removePromptSections).toContain('subagents');
    expect(psc.removePromptSections).toContain('messaging');

    // cascadeConfig should be nested inside customAgentSpec
    const toolConfig = req.customAgentSpec.cascadeConfig?.plannerConfig?.toolConfig;
    expect(toolConfig).toBeDefined();
    expect(toolConfig.mcp?.forceDisable).toBe(false);
    expect(toolConfig.grep?.forceDisable).toBe(true);
    expect(toolConfig.find?.forceDisable).toBe(true);
    expect(toolConfig.runCommand?.forceDisable).toBe(true);
    expect(toolConfig.code?.forceDisable).toBe(true);
    expect(toolConfig.viewFile?.forceDisable).toBe(true);
    expect(toolConfig.listDir?.forceDisable).toBe(true);
    expect(toolConfig.writeToFile?.forceDisable).toBe(true);
    expect(toolConfig.codeSearch?.forceDisable).toBe(true);
    expect(toolConfig.invokeSubagent?.enabled).toBe(false);
    expect(toolConfig.antigravityBrowser?.enabled).toBe(false);
    expect(toolConfig.disableSimpleResearchTools).toBe(true);
  });

  it('should yield tool_call + turn_end(tool_use) on allowed mcp Interaction', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => {
      cascade._emit('interaction', mcpInteraction('read_file', { path: '/src/main.ts' }));
    }, 5);

    const messages: Array<{ type: string; stopReason?: string; toolCallId?: string; toolName?: string; input?: any }> = [];
    const gen = bridge.handleRequest(session, 'Do something', 'test-model', new Set(['read_file']));
    for await (const msg of gen) {
      messages.push(msg as any);
      if (msg.type === 'turn_end') break;
    }

    expect(messages[0].type).toBe('tool_call');
    expect(messages[0].toolCallId).toMatch(/^toolu_/);
    expect(messages[0].toolName).toBe('read_file');
    expect(messages[0].input).toEqual({ path: '/src/main.ts' });
    expect(messages[1].type).toBe('turn_end');
    expect((messages[1] as any).stopReason).toBe('tool_use');
    expect(session.pendingInteraction).not.toBeNull();
    expect(session.pendingInteraction!.toolName).toBe('read_file');
    expect(cascade.off).not.toHaveBeenCalled();
  });

  it('should allow all mcp Interactions regardless of tool name', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);
    const interaction = mcpInteraction('write_file', { path: '/tmp/test' });
    const denySpy = interaction.deny;

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => { cascade._emit('interaction', interaction); }, 5);

    const messages: Array<{ type: string; stopReason?: string; toolCallId?: string; toolName?: string }> = [];
    // Pass allowedToolNames not containing write_file — but all mcp are allowed now
    const gen = bridge.handleRequest(session, 'Do something', 'test-model', new Set(['read_file']));
    for await (const msg of gen) {
      messages.push(msg as any);
      if (msg.type === 'turn_end') break;
    }

    // deny should NOT be called (mcp interactions are always allowed)
    expect(denySpy).not.toHaveBeenCalled();
    // tool_call should be emitted since mcp is always allowed
    expect(messages[0].type).toBe('tool_call');
    expect(messages[0].toolName).toBe('write_file');
    expect(messages[1].type).toBe('turn_end');
    expect(session.pendingInteraction).not.toBeNull();
  });

  it('should deny Interaction for non-mcp type', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);
    const denyFn = vi.fn().mockResolvedValue(undefined);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => {
      cascade._emit('interaction', {
        type: 'run_command',
        description: 'Run Command',
        stepIndex: 0,
        commandLine: 'ls',
        approve: vi.fn(),
        deny: denyFn,
      });
    }, 5);
    setTimeout(() => { cascade._emit('text', { delta: 'continued' }); }, 10);
    setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 15);

    const messages: string[] = [];
    const gen = bridge.handleRequest(session, 'Do something', 'test-model', new Set(['read_file']));
    for await (const msg of gen) {
      messages.push(msg.type);
      if (msg.type === 'turn_end') break;
    }

    expect(denyFn).toHaveBeenCalled();
    expect(messages).not.toContain('tool_call');
    expect(messages).toContain('stream_event');
    expect(session.pendingInteraction).toBeNull();
  });

  it('should yield error on Error event', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => { cascade._emit('error', { error: new Error('Something broke') }); }, 5);
    setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 15);

    const messages: string[] = [];
    const gen = bridge.handleRequest(session, 'Hi', 'test-model');
    for await (const msg of gen) {
      messages.push(msg.type);
    }

    expect(messages).toContain('error');
  });

  it('should clean up listeners after normal completion', async () => {
    const bridge = new CascadeBridge();
    const cascade = createMockCascade();
    const session = createSession(cascade);

    setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
    setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 5);

    const gen = bridge.handleRequest(session, 'Hi', 'test-model');
    for await (const _ of gen) { /* drain */ }

    expect(cascade.off).toHaveBeenCalledWith('text', expect.any(Function));
    expect(cascade.off).toHaveBeenCalledWith('thinking', expect.any(Function));
    expect(cascade.off).toHaveBeenCalledWith('statusChange', expect.any(Function));
    expect(cascade.off).toHaveBeenCalledWith('interaction', expect.any(Function));
    expect(cascade.off).toHaveBeenCalledWith('error', expect.any(Function));
  });

  describe('resumeStream', () => {
    it('should yield events from a resumed stream after tool_call', async () => {
      const bridge = new CascadeBridge();
      const cascade = createMockCascade();
      const session = createSession(cascade);

      setTimeout(() => { cascade._emit('statusChange', { status: 'running' }); }, 1);
      setTimeout(() => {
        cascade._emit('interaction', mcpInteraction('read_file', { path: '/src/main.ts' }));
      }, 5);

      const phase1: string[] = [];
      const gen1 = bridge.startStream(session, 'prompt', 'model', new Set(['read_file']));
      for await (const msg of gen1) {
        phase1.push(msg.type);
      }

      expect(phase1).toEqual(['tool_call', 'turn_end']);
      expect(session.pendingInteraction).not.toBeNull();
      expect(cascade.off).not.toHaveBeenCalled();

      setTimeout(() => { cascade._emit('text', { delta: 'Result text' }); }, 5);
      setTimeout(() => { cascade._emit('statusChange', { status: 'idle' }); }, 10);

      const phase2: Array<{ type: string; content?: string; stopReason?: string }> = [];
      const gen2 = bridge.resumeStream(session);
      for await (const msg of gen2) {
        phase2.push(msg as any);
      }

      expect(phase2[0].type).toBe('stream_event');
      expect(phase2[0].content).toBe('Result text');
      expect(phase2[1].type).toBe('turn_end');
      expect(phase2[1].stopReason).toBe('end_turn');
      expect(cascade.removeAllListeners).toHaveBeenCalled();
      expect(session.pendingInteraction).toBeNull();
    });
  });
});
