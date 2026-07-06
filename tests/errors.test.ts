import { describe, it, expect } from 'vitest';
import {
  ProxyError,
  InvalidRequestError,
  AuthenticationError,
  OverloadedError,
  ApiError,
  ServiceUnavailableError,
  classifyError,
  validateClaudeRequest,
} from '../server/errors.ts';

describe('ProxyError hierarchy', () => {
  it('InvalidRequestError should have 400 status', () => {
    const err = new InvalidRequestError('bad input');
    expect(err.httpStatus).toBe(400);
    expect(err.claudeType).toBe('invalid_request_error');
  });

  it('AuthenticationError should have 401 status', () => {
    const err = new AuthenticationError();
    expect(err.httpStatus).toBe(401);
    expect(err.claudeType).toBe('authentication_error');
  });

  it('OverloadedError should have 429 status', () => {
    const err = new OverloadedError();
    expect(err.httpStatus).toBe(429);
    expect(err.claudeType).toBe('overloaded_error');
  });

  it('ApiError should have 500 status', () => {
    const err = new ApiError('oops');
    expect(err.httpStatus).toBe(500);
    expect(err.claudeType).toBe('api_error');
  });

  it('ServiceUnavailableError should have 503 status', () => {
    const err = new ServiceUnavailableError();
    expect(err.httpStatus).toBe(503);
    expect(err.claudeType).toBe('service_unavailable_error');
  });

  it('toClaudeApiError should return Claude-style error body', () => {
    const err = new InvalidRequestError('test message');
    const body = err.toClaudeApiError();
    expect(body.type).toBe('error');
    expect(body.error).toEqual({
      type: 'invalid_request_error',
      message: 'test message',
    });
  });
});

describe('classifyError', () => {
  it('should return ProxyError as-is', () => {
    const err = new OverloadedError();
    expect(classifyError(err)).toBe(err);
  });

  it('should detect resource exhausted', () => {
    const err = new Error('RESOURCE_EXHAUSTED: quota exceeded');
    const classified = classifyError(err);
    expect(classified).toBeInstanceOf(OverloadedError);
  });

  it('should fallback to ApiError for unknown errors', () => {
    const classified = classifyError(new Error('something broke'));
    expect(classified).toBeInstanceOf(ApiError);
    expect(classified.message).toBe('something broke');
  });

  it('should handle string errors', () => {
    const classified = classifyError('string error');
    expect(classified).toBeInstanceOf(ApiError);
  });
});

describe('validateClaudeRequest', () => {
  it('should reject non-object body', () => {
    const { valid, error } = validateClaudeRequest('hello');
    expect(valid).toBe(false);
    expect(error).toBeInstanceOf(InvalidRequestError);
  });

  it('should reject missing messages', () => {
    const { valid, error } = validateClaudeRequest({});
    expect(valid).toBe(false);
    expect(error).toBeInstanceOf(InvalidRequestError);
  });

  it('should reject invalid role', () => {
    const { valid, error } = validateClaudeRequest({
      messages: [{ role: 'invalid', content: 'hi' }],
    });
    expect(valid).toBe(false);
    expect(error).toBeInstanceOf(InvalidRequestError);
  });

  it('should accept valid request', () => {
    const { valid, error } = validateClaudeRequest({
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect(valid).toBe(true);
    expect(error).toBeUndefined();
  });
});
