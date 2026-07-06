export interface Config {
  port: number;
  bodySizeLimit: string;
  sessionMax: number;
  sessionTtlMs: number;
  sessionPurgeIntervalMs: number;
  lsMode: 'launch' | 'connect';
  lsWorkspace: string;
  mcpHubPort: number;
  mcpPollIntervalMs: number;
  toolCallTimeoutMs: number;
  toolCallBufferSize: number;
  toolCallBufferMs: number;
}

const DEFAULTS: Config = {
  port: 8080,
  bodySizeLimit: '200mb',
  sessionMax: 32,
  sessionTtlMs: 3_600_000,
  sessionPurgeIntervalMs: 300_000,
  lsMode: 'launch',
  lsWorkspace: '/tmp/c2g-workspace',
  mcpHubPort: 33881,
  mcpPollIntervalMs: 1000,
  toolCallTimeoutMs: 600_000,
  toolCallBufferSize: 100,
  toolCallBufferMs: 100,
};

export function loadConfig(overrides?: Partial<Config>): Config {
  return {
    port: parseInt(process.env.PORT ?? '', 10) || DEFAULTS.port,
    bodySizeLimit: process.env.BODY_SIZE_LIMIT ?? DEFAULTS.bodySizeLimit,
    sessionMax: parseInt(process.env.SESSION_MAX ?? '', 10) || DEFAULTS.sessionMax,
    sessionTtlMs: parseInt(process.env.SESSION_TTL_MS ?? '', 10) || DEFAULTS.sessionTtlMs,
    sessionPurgeIntervalMs: parseInt(process.env.SESSION_PURGE_INTERVAL_MS ?? '', 10) || DEFAULTS.sessionPurgeIntervalMs,
    lsMode: (process.env.LS_MODE as 'launch' | 'connect') || DEFAULTS.lsMode,
    lsWorkspace: process.env.LS_WORKSPACE ?? DEFAULTS.lsWorkspace,
    mcpHubPort: parseInt(process.env.MCP_HUB_PORT ?? '', 10) || DEFAULTS.mcpHubPort,
    mcpPollIntervalMs: parseInt(process.env.MCP_POLL_INTERVAL_MS ?? '', 10) || DEFAULTS.mcpPollIntervalMs,
    toolCallTimeoutMs: parseInt(process.env.TOOL_CALL_TIMEOUT_MS ?? '', 10) || DEFAULTS.toolCallTimeoutMs,
    toolCallBufferSize: parseInt(process.env.TOOL_CALL_BUFFER_SIZE ?? '', 10) || DEFAULTS.toolCallBufferSize,
    toolCallBufferMs: parseInt(process.env.TOOL_CALL_BUFFER_MS ?? '', 10) || DEFAULTS.toolCallBufferMs,
    ...overrides,
  };
}
