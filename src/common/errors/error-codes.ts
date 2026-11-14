/**
 * The machine-readable half of an error response (PRD §12: "Standard errors
 * include statusCode, code, message, requestId and optional field errors").
 *
 * A client branches on `code`; `message` is for humans and may be reworded
 * without breaking anyone.
 */
export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  NOT_FOUND: 'NOT_FOUND',
  FORM_CHANGED: 'FORM_CHANGED',
  DRAFT_CONFLICT: 'DRAFT_CONFLICT',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  RESOURCE_CONFLICT: 'RESOURCE_CONFLICT',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  FORM_NOT_PUBLISHED: 'FORM_NOT_PUBLISHED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  EXPORT_TOO_LARGE: 'EXPORT_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];
