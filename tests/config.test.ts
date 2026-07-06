import { describe, it, expect } from 'vitest';
import { loadConfig } from '../server/config.ts';

describe('loadConfig', () => {
  it('should return defaults when no env vars are set', () => {
    const config = loadConfig();
    expect(config.port).toBe(8080);
    expect(config.bodySizeLimit).toBe('200mb');
    expect(config.sessionMax).toBe(32);
    expect(config.sessionTtlMs).toBe(3_600_000);
    expect(config.sessionPurgeIntervalMs).toBe(300_000);
    expect(config.lsMode).toBe('launch');
    expect(config.lsWorkspace).toBe('/tmp/c2g-workspace');
    expect(config.mcpHubPort).toBe(33881);
    expect(config.mcpPollIntervalMs).toBe(1000);
    expect(config.toolCallTimeoutMs).toBe(600_000);
    expect(config.toolCallBufferSize).toBe(100);
    expect(config.toolCallBufferMs).toBe(100);
  });

  it('should use env vars when set', () => {
    process.env.PORT = '3000';
    process.env.SESSION_MAX = '64';
    process.env.LS_MODE = 'connect';
    process.env.TOOL_CALL_TIMEOUT_MS = '300000';

    const config = loadConfig();
    expect(config.port).toBe(3000);
    expect(config.sessionMax).toBe(64);
    expect(config.lsMode).toBe('connect');
    expect(config.toolCallTimeoutMs).toBe(300_000);
  });

  it('should use overrides when provided', () => {
    const config = loadConfig({ port: 9000, sessionMax: 16 });
    expect(config.port).toBe(9000);
    expect(config.sessionMax).toBe(16);
  });
});
