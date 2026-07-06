import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { main } from '../../server/index.ts';
import { loadConfig, type Config } from '../../server/config.ts';

const PORT = 18766; // Different port from curl-api tests

const config: Config = {
  ...loadConfig(),
  port: PORT,
  sessionMax: 5,
  sessionTtlMs: 60000,
  lsWorkspace: '/tmp/c2g-cli-test',
  mcpHubPort: 0,
};

function runClaude(prompt: string, model = 'gemini-flash', timeoutMs = 180_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('claude', [`--model=${model}`, '-p', prompt], {
      env: { ...process.env, ANTHROPIC_BASE_URL: `http://localhost:${PORT}` },
      timeout: timeoutMs,
    });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

// Patterns that indicate tool unavailability or failure
const TOOL_UNAVAILABLE_PATTERNS = [
  /tool.*not.*available/i,
  /couldn.*execute/i,
  /couldn.*use.*tool/i,
  /failed.*to.*run.*tool/i,
  /permission.*denied.*tool/i,
  /subagent.*failed/i,
  /couldn.*use.*subagent/i,
];

// Patterns that indicate network errors or retries
const ERROR_LOG_PATTERNS = [
  /\[ERROR\]/i,
  /timed?\s*out/i,
  /retry(?:ing)?/i,
  /ECONNRESET/,
  /ETIMEDOUT/,
  /socket hang up/,
  /status.*429/,
  /status.*500/,
  /UnhandledPromiseRejection/,
  /Cannot read properties of undefined/,
];

// Server stderr log capture
let serverLogs = '';
const originalStderrWrite = process.stderr.write.bind(process.stderr);

function captureLogs() {
  process.stderr.write = ((chunk: any, ...args: any[]) => {
    serverLogs += String(chunk);
    return originalStderrWrite(chunk, ...args);
  }) as any;
}

function stopCapture() {
  process.stderr.write = originalStderrWrite;
}

describe('E2E: Claude CLI', () => {
  let server: Awaited<ReturnType<typeof main>>;

  beforeAll(async () => {
    serverLogs = '';
    captureLogs();
    server = await main(config);
    await new Promise(r => setTimeout(r, 5000));
  }, 30_000);

  afterAll(() => {
    stopCapture();
    server?.sessionManager?.stop();
    server?.mcpHub?.stop();
    server?.backend?.dispose();
  });

  it('should respond to basic text prompt', async () => {
    const { code, stdout, stderr } = await runClaude('このプロジェクトの概要を1文で説明して');
    expect(code).toBe(0);
    expect(stdout.length).toBeGreaterThan(0);
    // No tool unavailability messages
    for (const pat of TOOL_UNAVAILABLE_PATTERNS) {
      expect(stdout).not.toMatch(pat);
      expect(stderr).not.toMatch(pat);
    }
  }, 180_000);

  it('should execute tool calls (ls)', async () => {
    const { code, stdout, stderr } = await runClaude('カレントディレクトリのファイル一覧をlsコマンドで表示して');
    expect(code).toBe(0);
    // LS workspace には .mcp.json が存在する
    expect(stdout).toContain('.mcp.json');
    for (const pat of TOOL_UNAVAILABLE_PATTERNS) {
      expect(stdout).not.toMatch(pat);
      expect(stderr).not.toMatch(pat);
    }
  }, 180_000);

  it('should handle subagent workflow', async () => {
    const { code, stdout, stderr } = await runClaude(
      'このプロジェクトを解説して。サブシステムごとにsubagentをつかって調査したうえでその結果を集約して報告せよ',
      'gemini-pro-low',
    );
    expect(code).toBe(0);
    expect(stdout.length).toBeGreaterThan(100);
    for (const pat of TOOL_UNAVAILABLE_PATTERNS) {
      expect(stdout).not.toMatch(pat);
      expect(stderr).not.toMatch(pat);
    }
  }, 180_000);

  it('should not have server errors in logs', () => {
    for (const pat of ERROR_LOG_PATTERNS) {
      expect(serverLogs).not.toMatch(pat);
    }
  });
});
