import { describe, it, expect } from 'vitest';
import { SSEWriter } from '../../server/converters/stream.ts';

describe('SSEWriter', () => {
  it('should write a basic event', () => {
    const writer = new SSEWriter();
    writer.write('test', { foo: 'bar' });
    expect(writer.flush()).toBe('event: test\ndata: {"foo":"bar"}\n\n');
  });

  it('should write message_start event', () => {
    const writer = new SSEWriter();
    writer.writeMessageStart('claude-sonnet-4-20250514');
    const output = writer.flush();
    expect(output).toContain('event: message_start');
    expect(output).toContain('"type":"message_start"');
    expect(output).toContain('"model":"claude-sonnet-4-20250514"');
  });

  it('should write ping event', () => {
    const writer = new SSEWriter();
    writer.writePing();
    expect(writer.flush()).toContain('event: ping');
  });

  it('should write content_block_start for text', () => {
    const writer = new SSEWriter();
    writer.writeContentBlockStart('text', 'text-123');
    const output = writer.flush();
    expect(output).toContain('event: content_block_start');
    expect(output).toContain('"type":"text"');
  });

  it('should write content_block_delta for text_delta', () => {
    const writer = new SSEWriter();
    writer.writeContentBlockDelta('text_delta', 'Hello', 'text-456');
    const output = writer.flush();
    expect(output).toContain('event: content_block_delta');
    expect(output).toContain('"type":"text_delta"');
    expect(output).toContain('"text":"Hello"');
  });

  it('should write content_block_stop', () => {
    const writer = new SSEWriter();
    writer.writeContentBlockStop('text-789');
    const output = writer.flush();
    expect(output).toContain('event: content_block_stop');
    expect(output).toContain('"type":"content_block_stop"');
    expect(output).toContain('"index":0');
  });

  it('should write message_delta with stop_reason', () => {
    const writer = new SSEWriter();
    writer.writeMessageDelta('end_turn', { input_tokens: 10, output_tokens: 50 });
    const output = writer.flush();
    expect(output).toContain('event: message_delta');
    expect(output).toContain('"stop_reason":"end_turn"');
    expect(output).toContain('"input_tokens":10');
    expect(output).toContain('"output_tokens":50');
  });

  it('should write message_stop', () => {
    const writer = new SSEWriter();
    writer.writeMessageStop();
    expect(writer.flush()).toBe('event: message_stop\ndata: {}\n\n');
  });

  it('should write error event', () => {
    const writer = new SSEWriter();
    writer.writeError('api_error', 'Something went wrong');
    const output = writer.flush();
    expect(output).toContain('event: error');
    expect(output).toContain('"type":"api_error"');
    expect(output).toContain('"message":"Something went wrong"');
  });

  it('should accumulate multiple events', () => {
    const writer = new SSEWriter();
    writer.writePing();
    writer.write('custom', { key: 'val' });
    const output = writer.flush();
    expect(output).toBe(
      'event: ping\ndata: {}\n\n' +
      'event: custom\ndata: {"key":"val"}\n\n'
    );
  });

  it('should clear buffer after flush', () => {
    const writer = new SSEWriter();
    writer.writePing();
    writer.flush();
    expect(writer.flush()).toBe('');
  });

  describe('content block index tracking', () => {
    it('should start at index 0', () => {
      const writer = new SSEWriter();
      writer.writeContentBlockStart('text');
      const output = writer.flush();
      expect(output).toContain('"index":0');
    });

    it('should increment index after writeContentBlockStop', () => {
      const writer = new SSEWriter();
      writer.writeContentBlockStart('text');
      writer.writeContentBlockDelta('text_delta', 'hello');
      writer.writeContentBlockStop();

      writer.writeContentBlockStart('tool_use', 'toolu_123', { name: 'bash' });
      const output = writer.flush();
      // The tool_use block should have index 1
      const lines = output.split('\n\n').filter(l => l.includes('content_block_start'));
      expect(lines.length).toBe(2);
      expect(lines[0]).toContain('"index":0');
      expect(lines[1]).toContain('"index":1');
    });

    it('should use same index for start, delta, stop of same block', () => {
      const writer = new SSEWriter();
      writer.writeContentBlockStart('text');
      writer.writeContentBlockDelta('text_delta', 'hello');
      writer.writeContentBlockStop();
      const output = writer.flush();

      // All three events should have index 0
      const indexMatches = output.match(/"index":\d+/g);
      expect(indexMatches).toEqual(['"index":0', '"index":0', '"index":0']);
    });

    it('should handle multiple blocks with correct indices', () => {
      const writer = new SSEWriter();

      // Block 0: text
      writer.writeContentBlockStart('text');
      writer.writeContentBlockDelta('text_delta', 'Thinking...');
      writer.writeContentBlockStop();

      // Block 1: tool_use
      writer.writeContentBlockStart('tool_use', 'toolu_abc', { name: 'read_file' });
      writer.writeContentBlockDelta('input_json_delta', '{"path":"/tmp/x"}');
      writer.writeContentBlockStop();

      // Block 2: another text
      writer.writeContentBlockStart('text');
      writer.writeContentBlockDelta('text_delta', 'Done.');
      writer.writeContentBlockStop();

      const output = writer.flush();
      const indexMatches = [...output.matchAll(/"index":(\d+)/g)].map(m => parseInt(m[1]));
      // 0,0,0, 1,1,1, 2,2,2
      expect(indexMatches).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    });

    it('should reset index on resetIndex()', () => {
      const writer = new SSEWriter();
      writer.writeContentBlockStart('text');
      writer.writeContentBlockStop(); // stop also emits index 0

      writer.resetIndex();
      writer.writeContentBlockStart('text');
      const output = writer.flush();
      // content_block_start(0), content_block_stop(0), content_block_start(0)
      const indexMatches = [...output.matchAll(/"index":(\d+)/g)].map(m => parseInt(m[1]));
      expect(indexMatches).toEqual([0, 0, 0]);
    });
  });
});
