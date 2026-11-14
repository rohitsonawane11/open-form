import { HttpException, HttpStatus } from '@nestjs/common';

import type { FieldError } from '../interfaces/field-error.interface';
import { ErrorCode } from './error-codes';
import type { ErrorCodeValue } from './error-codes';

/**
 * An HttpException that also carries a machine-readable code and, where the
 * failure is field-level, the structured errors.
 *
 * Extends HttpException rather than replacing it so Nest's own handling (and
 * anything that catches HttpException) keeps working; the filter reads the
 * extra fields off it.
 */
export class DomainException extends HttpException {
  constructor(
    readonly code: ErrorCodeValue,
    status: HttpStatus,
    message: string,
    readonly fieldErrors?: FieldError[],
  ) {
    super({ code, message, errors: fieldErrors }, status);
  }
}

/** PRD §3: another user's private resource is a 404, never a 403. */
export class NotFoundError extends DomainException {
  constructor(message = 'Not found') {
    super(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, message);
  }
}

/** PRD §8: a submission carrying a stale publicationVersion. */
export class FormChangedError extends DomainException {
  constructor(currentVersion: number) {
    super(
      ErrorCode.FORM_CHANGED,
      HttpStatus.CONFLICT,
      `This form was republished and is now at version ${currentVersion}. Reload to see the current questions.`,
    );
  }
}

/** PRD §6: an autosave or publish against a draft revision the client has not seen. */
export class DraftConflictError extends DomainException {
  constructor(expected: number, current: number) {
    super(
      ErrorCode.DRAFT_CONFLICT,
      HttpStatus.CONFLICT,
      `This form was changed elsewhere. Expected revision ${expected}, current is ${current}.`,
    );
  }
}

/** PRD §8: same Idempotency-Key, different payload. */
export class IdempotencyConflictError extends DomainException {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_CONFLICT,
      HttpStatus.CONFLICT,
      'This idempotency key was already used with a different submission.',
    );
  }
}

/** PRD §8/§12: answers that do not satisfy the published schema. */
export class AnswerValidationError extends DomainException {
  constructor(errors: FieldError[]) {
    super(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.UNPROCESSABLE_ENTITY,
      errors[0]?.message ?? 'One or more answers are invalid.',
      errors,
    );
  }
}

/** PRD §9: an export above the row cap. */
export class ExportTooLargeError extends DomainException {
  constructor(total: number, limit: number) {
    super(
      ErrorCode.EXPORT_TOO_LARGE,
      HttpStatus.UNPROCESSABLE_ENTITY,
      `This export has ${total} responses, above the ${limit} limit. Narrow the date range and export in parts.`,
    );
  }
}

/** PRD §8: the form-wide abuse ceiling. */
export class FormRateLimitedError extends DomainException {
  constructor() {
    super(
      ErrorCode.RATE_LIMITED,
      HttpStatus.TOO_MANY_REQUESTS,
      'This form is receiving too many submissions right now. Please try again shortly.',
    );
  }
}
