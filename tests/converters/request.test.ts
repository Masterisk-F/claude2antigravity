import { describe, it, expect } from 'vitest';
import { mapModelName, extractSystemPrompt } from '../../server/converters/request.ts';

describe('mapModelName', () => {
  it('should map opus to Claude_Opus_4.6_Thinking', () => {
    expect(mapModelName('claude-opus-4-20250514')).toBe('Claude_Opus_4.6_Thinking');
    expect(mapModelName('opus')).toBe('Claude_Opus_4.6_Thinking');
    expect(mapModelName('claude-3-opus')).toBe('Claude_Opus_4.6_Thinking');
  });

  it('should map sonnet to Claude_Sonnet_4.6_Thinking', () => {
    expect(mapModelName('claude-sonnet-4-20250514')).toBe('Claude_Sonnet_4.6_Thinking');
    expect(mapModelName('sonnet')).toBe('Claude_Sonnet_4.6_Thinking');
  });

  it('should map haiku to Gemini_3.5_Flash_Low', () => {
    expect(mapModelName('claude-haiku-3-5')).toBe('Gemini_3.5_Flash_Low');
    expect(mapModelName('haiku')).toBe('Gemini_3.5_Flash_Low');
  });

  it('should map gemini-pro', () => {
    expect(mapModelName('gemini-pro')).toBe('Gemini_3.1_Pro_High');
  });

  it('should map gemini-flash', () => {
    expect(mapModelName('gemini-flash')).toBe('Gemini_3.5_Flash_High');
  });

  it('should pass through names containing underscore', () => {
    expect(mapModelName('Gemini_3.5_Flash_High')).toBe('Gemini_3.5_Flash_High');
    expect(mapModelName('Claude_Sonnet_4.6_Thinking')).toBe('Claude_Sonnet_4.6_Thinking');
  });

  it('should default to Gemini_3.5_Flash_High for unknown names', () => {
    expect(mapModelName('unknown-model')).toBe('Gemini_3.5_Flash_High');
  });
});

describe('extractSystemPrompt', () => {
  it('should return empty string for no system parameter', () => {
    expect(extractSystemPrompt({ messages: [] })).toBe('');
  });

  it('should extract string system parameter', () => {
    const result = extractSystemPrompt({
      system: 'You are a helpful assistant.',
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(result).toBe('You are a helpful assistant.');
  });

  it('should join array system parameter', () => {
    const result = extractSystemPrompt({
      system: [{ text: 'Be helpful.' }, { text: 'Be concise.' }],
      messages: [],
    });
    expect(result).toBe('Be helpful.\nBe concise.');
  });

  it('should extract system messages from messages array', () => {
    const result = extractSystemPrompt({
      messages: [
        { role: 'system', content: 'System instruction' },
        { role: 'user', content: 'Hello' },
      ],
    });
    expect(result).toBe('System instruction');
  });

  it('should combine system parameter and system messages', () => {
    const result = extractSystemPrompt({
      system: 'Param instruction.',
      messages: [
        { role: 'system', content: 'Message instruction.' },
        { role: 'user', content: 'Hello' },
      ],
    });
    expect(result).toBe('Param instruction.\nMessage instruction.');
  });
});
