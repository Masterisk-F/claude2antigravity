import type { ClaudeMessage } from './types.ts';

// ── Proxy Error Hierarchy ─────────────────────────────────────

export class ProxyError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number,
    public readonly claudeType: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'ProxyError';
  }

  toClaudeApiError(): Record<string, unknown> {
    return {
      type: 'error',
      error: {
        type: this.claudeType,
        message: this.message,
      },
    };
  }
}

export class InvalidRequestError extends ProxyError {
  constructor(message: string, cause?: unknown) {
    super(message, 400, 'invalid_request_error', cause);
    this.name = 'InvalidRequestError';
  }
}

export class AuthenticationError extends ProxyError {
  constructor(message = 'Invalid API key') {
    super(message, 401, 'authentication_error');
    this.name = 'AuthenticationError';
  }
}

export class OverloadedError extends ProxyError {
  constructor(message = 'Service is overloaded. Please try again later.', cause?: unknown) {
    super(message, 429, 'overloaded_error', cause);
    this.name = 'OverloadedError';
  }
}

export class ApiError extends ProxyError {
  constructor(message: string, cause?: unknown) {
    super(message, 500, 'api_error', cause);
    this.name = 'ApiError';
  }
}

export class ServiceUnavailableError extends ProxyError {
  constructor(message = 'Language Server is not available. Please try again later.') {
    super(message, 503, 'service_unavailable_error');
    this.name = 'ServiceUnavailableError';
  }
}

// ── Classification ────────────────────────────────────────────

export function classifyError(err: unknown): ProxyError {
  if (err instanceof ProxyError) return err;

  const msg = extractMessage(err);

  // ConnectRPC / gRPC resource exhausted
  if (isResourceExhausted(err)) {
    return new OverloadedError('Resource exhausted. Please reduce request rate.', err);
  }

  // Generic fallback
  return new ApiError(msg, err);
}

function extractMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'An unexpected error occurred';
}

function isResourceExhausted(err: unknown): boolean {
  const str = String(err);
  return (
    str.includes('RESOURCE_EXHAUSTED') ||
    str.includes('rate_limit') ||
    str.includes('429') ||
    str.includes('quota')
  );
}

// ── Request validation helpers ─────────────────────────────────

export function validateClaudeRequest(body: unknown): {
  valid: boolean;
  error?: ProxyError;
} {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: new InvalidRequestError('Request body must be a JSON object') };
  }

  const req = body as Record<string, unknown>;

  // API key is not validated, but must be present
  // (validation happens at route level)

  if (!req.messages || !Array.isArray(req.messages)) {
    return { valid: false, error: new InvalidRequestError('messages is required and must be an array') };
  }

  for (const msg of req.messages as ClaudeMessage[]) {
    if (!msg.role || !['user', 'assistant', 'system'].includes(msg.role)) {
      return {
        valid: false,
        error: new InvalidRequestError(`Invalid role: ${msg.role}. Must be 'user', 'assistant', or 'system'`),
      };
    }
  }

  return { valid: true };
}
