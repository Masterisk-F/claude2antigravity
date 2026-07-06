import { describe, it, expect } from 'vitest';
import { serializeHistory } from '../../server/converters/history.ts';

describe('serializeHistory', () => {
  it('should serialize user message', () => {
    const result = serializeHistory([
      { role: 'user', content: 'Hello' },
    ]);
    expect(result).toBe('[User]: Hello\n');
  });

  it('should serialize assistant message', () => {
    const result = serializeHistory([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ]);
    expect(result).toBe('[User]: Hi\n[Assistant]: Hello!\n');
  });

  it('should serialize tool result', () => {
    const result = serializeHistory([
      { role: 'user', content: 'Read file' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: '/tmp/x' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file content' }] },
    ]);
    expect(result).toContain('[Assistant tool \'read_file\']');
    expect(result).toContain('[Tool returned]:');
    expect(result).toContain('file content');
  });

  it('should handle text content blocks', () => {
    const result = serializeHistory([
      { role: 'user', content: [{ type: 'text', text: 'Hello there' }] },
    ]);
    expect(result).toBe('[User]: Hello there\n');
  });

  it('should handle image blocks with placeholder', () => {
    const result = serializeHistory([
      { role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'abc' } }] },
    ]);
    expect(result).toContain('What is this?');
    expect(result).toContain('[Image: image/png]');
  });

  it('should handle document blocks with placeholder', () => {
    const result = serializeHistory([
      { role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'abc' } }] },
    ]);
    expect(result).toContain('[Document: application/pdf]');
  });

  it('should return empty string for empty messages', () => {
    expect(serializeHistory([])).toBe('');
  });
});
