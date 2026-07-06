import { describe, it, expect } from 'vitest';
import { cleanAndFixArguments } from '../../server/mcp/tool-schema-fixer.ts';

describe('cleanAndFixArguments', () => {
  it('should convert string numbers to actual numbers', () => {
    const result = cleanAndFixArguments(
      { count: '123' },
      { type: 'object', properties: { count: { type: 'number' } } },
    );
    expect(result.count).toBe(123);
  });

  it('should convert string booleans to actual booleans', () => {
    const result = cleanAndFixArguments(
      { enabled: 'true', flag: 'false' },
      { type: 'object', properties: { enabled: { type: 'boolean' }, flag: { type: 'boolean' } } },
    );
    expect(result.enabled).toBe(true);
    expect(result.flag).toBe(false);
  });

  it('should remove unknown properties', () => {
    const result = cleanAndFixArguments(
      { known: 'ok', unknown: 'bad' },
      { type: 'object', properties: { known: { type: 'string' } } },
    );
    expect(result.known).toBe('ok');
    expect(result).not.toHaveProperty('unknown');
  });

  it('should handle nested objects', () => {
    const result = cleanAndFixArguments(
      { nested: { value: '42' } },
      {
        type: 'object',
        properties: {
          nested: {
            type: 'object',
            properties: { value: { type: 'number' } },
          },
        },
      },
    );
    expect(result.nested).toEqual({ value: 42 });
  });

  it('should handle empty args', () => {
    expect(cleanAndFixArguments({}, { type: 'object' })).toEqual({});
  });
});
