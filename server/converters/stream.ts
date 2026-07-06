/**
 * SSE (Server-Sent Events) writer for Claude Messages API format.
 */

const encoder = new TextEncoder();

export class SSEWriter {
  private buffer: string[] = [];
  private currentIndex = 0;

  write(event: string, data: unknown): void {
    this.buffer.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /**
   * Returns the accumulated SSE data as a single string and clears the buffer.
   */
  flush(): string {
    const result = this.buffer.join('');
    this.buffer = [];
    return result;
  }

  /**
   * Returns a Uint8Array suitable for Response stream.
   */
  flushBytes(): Uint8Array {
    const text = this.flush();
    return encoder.encode(text);
  }

  /**
   * Reset the content block index counter (for a new message).
   */
  resetIndex(): void {
    this.currentIndex = 0;
  }

  // ── Claude API SSE helpers ──────────────────────────────────

  writeMessageStart(model: string): void {
    this.write('message_start', {
      type: 'message_start',
      message: {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  writePing(): void {
    this.write('ping', {});
  }

  writeContentBlockStart(type: string, blockId?: string, extra?: Record<string, unknown>): void {
    const data: Record<string, unknown> = { type: 'content_block_start', index: this.currentIndex };
    if (type === 'text') {
      data.content_block = { type: 'text', text: '' };
    } else if (type === 'tool_use') {
      data.content_block = {
        type: 'tool_use',
        id: blockId ?? `toolu_${Date.now()}`,
        name: extra?.name ?? '',
        input: {},
      };
    } else if (type === 'thinking') {
      data.content_block = { type: 'thinking', thinking: '', signature: extra?.signature ?? '' };
    } else {
      data.content_block = { type, ...extra };
    }
    this.write('content_block_start', data);
  }

  writeContentBlockDelta(type: string, text: string, blockId?: string): void {
    const delta: Record<string, unknown> = { type: 'content_block_delta', index: this.currentIndex };
    if (type === 'text_delta') {
      delta.delta = { type: 'text_delta', text };
    } else if (type === 'input_json_delta') {
      delta.delta = { type: 'input_json_delta', partial_json: text };
    } else if (type === 'thinking_delta') {
      delta.delta = { type: 'thinking_delta', thinking: text };
    } else {
      delta.delta = { type, [type === 'text_delta' ? 'text' : 'partial_json']: text };
    }
    this.write('content_block_delta', delta);
  }

  writeContentBlockStop(blockId?: string): void {
    this.write('content_block_stop', { type: 'content_block_stop', index: this.currentIndex });
    this.currentIndex++;
  }

  writeMessageDelta(
    stopReason: string,
    usage?: { input_tokens: number; output_tokens: number },
  ): void {
    this.write('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: usage ?? { input_tokens: 0, output_tokens: 0 },
    });
  }

  writeMessageStop(): void {
    this.write('message_stop', {});
  }

  writeError(claudeType: string, message: string): void {
    this.write('error', {
      type: 'error',
      error: { type: claudeType, message },
    });
  }
}
