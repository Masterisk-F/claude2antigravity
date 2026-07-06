import { Router, type Request, type Response } from 'express';
import type { Config } from '../config.js';
import type { ClaudeRequest, BridgeMessage } from '../types.js';
import { mapModelName, extractSystemPrompt } from '../converters/request.js';
import { serializeHistory } from '../converters/history.js';
import { SSEWriter } from '../converters/stream.js';
import { validateClaudeRequest, classifyError } from '../errors.js';
import { CascadeBridge } from '../bridge/cascade-bridge.js';
import { SessionManager } from '../bridge/session-manager.js';
import { McpHub } from '../mcp/mcp-hub.js';

/**
 * Create the POST /v1/messages route handler.
 */
export function createMessagesRouter(
  sessionManager: SessionManager,
  cascadeBridge: CascadeBridge,
  _config: Config,
  mcpHub: McpHub,
): Router {
  const router = Router();

  router.post('/v1/messages', async (req: Request, res: Response) => {
    try {
      console.error(`[REQUEST] ${req.method} ${req.path} model=${(req.body as any)?.model} messages=${(req.body as any)?.messages?.length} stream=${(req.body as any)?.stream}`);

      // Validate request
      const { valid, error } = validateClaudeRequest(req.body);
      if (!valid) {
        const status = error?.httpStatus ?? 400;
        res.status(status).json(error?.toClaudeApiError() ?? { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid request' } });
        return;
      }

      const claudeReq = req.body as ClaudeRequest;

      // Check API key — accept x-api-key header or Authorization: Bearer
      const xApiKey = req.headers['x-api-key'] as string | undefined;
      const authHeader = req.headers['authorization'] as string | undefined;
      const bearerKey = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
      const apiKey = xApiKey || bearerKey;
      if (!apiKey || apiKey.trim() === '') {
        res.status(401).json({
          type: 'error',
          error: { type: 'authentication_error', message: 'API key is required. Provide x-api-key or Authorization: Bearer header.' },
        });
        return;
      }

      // Map model name
      const model = mapModelName(claudeReq.model);
      const isStreaming = claudeReq.stream !== false;

      // Register tools with McpHub
      if (claudeReq.tools?.length) {
        mcpHub.setTools(claudeReq.tools);
      }

      // Build allowed tool names set for Interaction filtering
      const allowedToolNames = new Set<string>(
        (claudeReq.tools ?? []).map(t => t.name),
      );

      // Extract system prompt
      const systemPrompt = extractSystemPrompt({
        system: claudeReq.system,
        messages: claudeReq.messages,
      });

      // ── tool_result 検出フロー (§4.2) ──
      const lastMessage = claudeReq.messages[claudeReq.messages.length - 1];
      const toolResults = (lastMessage?.role === 'user' && Array.isArray(lastMessage.content))
        ? (lastMessage.content as any[]).filter((b: any) => b.type === 'tool_result')
        : [];

      if (toolResults.length > 0) {
        const firstToolUseId = toolResults[0].tool_use_id as string;
        const session = sessionManager.findByToolUseId(firstToolUseId);

        if (!session) {
          console.error(`[TOOL_RESULT] No session for tool_use_id=${firstToolUseId}, falling through to normal flow`);
        } else {
          // §4.2: approve() + preResolve for each tool_result
          for (const tr of toolResults) {
            const toolUseId = tr.tool_use_id as string;
            const result = tr.content as string;
            const isError = (tr.is_error as boolean) ?? false;

            // Approve the interaction → LS transitions to RUNNING
            if (session.pendingInteraction) {
              await session.pendingInteraction.approve();
            }

            // Pre-resolve in McpHub so /call returns immediately
            mcpHub.preResolve(toolUseId, result, isError ? 'Tool returned error' : undefined);

            // Clean up index
            sessionManager.clearPendingInteraction(toolUseId);
          }

          // §4.2: resumeStream to get the continuation
          if (isStreaming) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();

            const writer = new SSEWriter();
            writer.writeMessageStart(claudeReq.model);
            res.write(writer.flushBytes());
            writer.writePing();
            res.write(writer.flushBytes());

            let aborted = false;
            req.on('close', () => { aborted = true; });

            const gen = cascadeBridge.resumeStream(session);
            let currentBlockActive = false;
            let hasContent = false;

            try {
              for await (const msg of gen) {
                if (aborted) break;
                const result = writeSSEMessage(writer, msg, res, { currentBlockActive, hasContent });
                currentBlockActive = result.currentBlockActive;
                hasContent = result.hasContent;
              }

              if (!aborted && !hasContent) {
                writeEmptyFallback(writer, res);
              }
            } catch (err) {
              if (!aborted) {
                writer.writeError('api_error', classifyError(err).message);
                res.write(writer.flushBytes());
                writer.writeMessageStop();
                res.write(writer.flushBytes());
              }
            }

            res.end();
            return;
          }

          // Non-streaming tool_result path
          const allText: string[] = [];
          let hasError = false;
          try {
            const gen = cascadeBridge.resumeStream(session);
            for await (const msg of gen) {
              if (msg.type === 'stream_event') allText.push(msg.content);
              else if (msg.type === 'turn_end') break;
              else if (msg.type === 'error') {
                hasError = true;
                res.status(msg.error.httpStatus).json(msg.error.toClaudeApiError());
                break;
              }
            }
          } catch (err) {
            hasError = true;
            res.status(classifyError(err).httpStatus).json(classifyError(err).toClaudeApiError());
          }
          if (!hasError) {
            res.json({
              id: `msg_${Date.now()}`,
              type: 'message',
              role: 'assistant',
              model: claudeReq.model,
              content: [{ type: 'text', text: allText.join('') }],
              usage: { input_tokens: 0, output_tokens: 0 },
            });
          }
          return;
        }
      }

      // ── 通常フロー: sendMessage / startStream ──
      const history = serializeHistory(claudeReq.messages);
      const fullPrompt = systemPrompt
        ? `=== SYSTEM CONTEXT ===\n${systemPrompt}\n\n=== USER INSTRUCTION ===\n${history}`
        : history;

      const session = await sessionManager.findOrCreate(claudeReq.messages);

      if (isStreaming) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();

        const writer = new SSEWriter();
        writer.writeMessageStart(claudeReq.model);
        res.write(writer.flushBytes());
        writer.writePing();
        res.write(writer.flushBytes());

        let aborted = false;
        req.on('close', () => { aborted = true; });

        const gen = cascadeBridge.startStream(session, fullPrompt, model, allowedToolNames, (toolCallId, s) => {
          sessionManager.registerPendingInteraction(toolCallId, s);
        });
        let currentBlockActive = false;
        let hasContent = false;

        try {
          for await (const msg of gen) {
            if (aborted) break;
            const result = writeSSEMessage(writer, msg, res, { currentBlockActive, hasContent });
            currentBlockActive = result.currentBlockActive;
            hasContent = result.hasContent;
          }

          if (!aborted && !hasContent) {
            writeEmptyFallback(writer, res);
          }
        } catch (err) {
          if (!aborted) {
            writer.writeError('api_error', classifyError(err).message);
            res.write(writer.flushBytes());
            writer.writeMessageStop();
            res.write(writer.flushBytes());
          }
        }

        res.end();
      } else {
        // Non-streaming
        const allText: string[] = [];
        let hasError = false;

        try {
          const gen = cascadeBridge.startStream(session, fullPrompt, model, allowedToolNames);
          for await (const msg of gen) {
            if (msg.type === 'stream_event') allText.push(msg.content);
            else if (msg.type === 'turn_end') break;
            else if (msg.type === 'error') {
              hasError = true;
              res.status(msg.error.httpStatus).json(msg.error.toClaudeApiError());
              break;
            }
          }
        } catch (err) {
          hasError = true;
          res.status(classifyError(err).httpStatus).json(classifyError(err).toClaudeApiError());
        }

        if (!hasError) {
          res.json({
            id: `msg_${Date.now()}`,
            type: 'message',
            role: 'assistant',
            model: claudeReq.model,
            content: [{ type: 'text', text: allText.join('') }],
            usage: { input_tokens: 0, output_tokens: 0 },
          });
        }
      }
    } catch (err) {
      const proxyErr = classifyError(err);
      if (!res.headersSent) {
        res.status(proxyErr.httpStatus).json(proxyErr.toClaudeApiError());
      } else {
        res.end();
      }
    }
  });

  // Health check
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  return router;
}

// ── SSE helpers ──

function writeSSEMessage(
  writer: SSEWriter,
  msg: BridgeMessage,
  res: Response,
  state: { currentBlockActive: boolean; hasContent: boolean },
): { currentBlockActive: boolean; hasContent: boolean } {
  let { currentBlockActive, hasContent } = state;

  switch (msg.type) {
    case 'stream_event': {
      if (!currentBlockActive) {
        writer.writeContentBlockStart('text');
        res.write(writer.flushBytes());
        currentBlockActive = true;
        hasContent = true;
      }
      writer.writeContentBlockDelta('text_delta', msg.content);
      res.write(writer.flushBytes());
      break;
    }
    case 'thinking': {
      if (currentBlockActive) {
        writer.writeContentBlockStop();
        res.write(writer.flushBytes());
        currentBlockActive = false;
      }
      writer.writeContentBlockStart('thinking');
      res.write(writer.flushBytes());
      writer.writeContentBlockDelta('thinking_delta', msg.content);
      res.write(writer.flushBytes());
      writer.writeContentBlockStop();
      res.write(writer.flushBytes());
      break;
    }
    case 'tool_call': {
      if (currentBlockActive) {
        writer.writeContentBlockStop();
        res.write(writer.flushBytes());
        currentBlockActive = false;
      }
      writer.writeContentBlockStart('tool_use', msg.toolCallId, { name: msg.toolName });
      res.write(writer.flushBytes());
      writer.writeContentBlockDelta('input_json_delta', JSON.stringify(msg.input));
      res.write(writer.flushBytes());
      writer.writeContentBlockStop();
      res.write(writer.flushBytes());
      hasContent = true;
      break;
    }
    case 'turn_end': {
      if (currentBlockActive) {
        writer.writeContentBlockStop();
        res.write(writer.flushBytes());
        currentBlockActive = false;
      }
      hasContent = true;
      writer.writeMessageDelta(msg.stopReason, msg.usage ?? { input_tokens: 0, output_tokens: 0 });
      res.write(writer.flushBytes());
      writer.writeMessageStop();
      res.write(writer.flushBytes());
      break;
    }
    case 'error': {
      if (currentBlockActive) {
        writer.writeContentBlockStop();
        res.write(writer.flushBytes());
        currentBlockActive = false;
      }
      hasContent = true;
      writer.writeMessageDelta('error');
      res.write(writer.flushBytes());
      writer.writeError(msg.error.claudeType, msg.error.message);
      res.write(writer.flushBytes());
      writer.writeMessageStop();
      res.write(writer.flushBytes());
      break;
    }
  }

  return { currentBlockActive, hasContent };
}

function writeEmptyFallback(writer: SSEWriter, res: Response): void {
  writer.writeContentBlockStart('text');
  res.write(writer.flushBytes());
  writer.writeContentBlockDelta('text_delta', '');
  res.write(writer.flushBytes());
  writer.writeContentBlockStop();
  res.write(writer.flushBytes());
  writer.writeMessageDelta('end_turn');
  res.write(writer.flushBytes());
  writer.writeMessageStop();
  res.write(writer.flushBytes());
}
