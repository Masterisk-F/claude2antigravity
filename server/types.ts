import type { ProxyError } from './errors.ts';

// ── Claude API request types ──────────────────────────────────

export interface ClaudeMessage {
  role: 'user' | 'assistant' | 'system';
  content: string | ContentBlock[];
}

export type ContentBlock =
  | TextBlock
  | ImageBlock
  | DocumentBlock
  | ToolUseBlock
  | ToolResultBlock;

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ImageBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export interface DocumentBlock {
  type: 'document';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export interface ToolDefinition {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export interface ClaudeRequest {
  model: string;
  messages: ClaudeMessage[];
  system?: string | { text: string }[];
  stream?: boolean;
  tools?: ToolDefinition[];
  max_tokens?: number;
}

// ── SDK / internal types ──────────────────────────────────────

export interface SerializedTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface PendingInteraction {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  stepIndex: number;
  approve: () => Promise<void>;
}

export interface SessionContext {
  sessionId: string;
  cascade: unknown; // Cascade type from SDK - typed at runtime
  pastTurns: SerializedTurn[];
  pendingInteraction: PendingInteraction | null;
  webSearchState: {
    requests: number;
    pendingCitations: string[];
  };
  lastUsed: number;
  createdAt: number;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  server_tool_use?: {
    web_search_requests: number;
  };
}

// ── Bridge messages (internal event protocol) ─────────────────

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'error';

export interface BridgeStreamEvent {
  type: 'stream_event';
  content: string;
  stepIndex?: number;
}

export interface BridgeThinking {
  type: 'thinking';
  content: string;
}

export interface BridgeTurnEnd {
  type: 'turn_end';
  stopReason: StopReason;
  usage?: Usage;
}

export interface BridgeToolCall {
  type: 'tool_call';
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface BridgeServerToolCall {
  type: 'server_tool_call';
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface BridgeError {
  type: 'error';
  error: ProxyError;
}

export type BridgeMessage =
  | BridgeStreamEvent
  | BridgeThinking
  | BridgeTurnEnd
  | BridgeToolCall
  | BridgeServerToolCall
  | BridgeError;
