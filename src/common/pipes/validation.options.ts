import type { ValidationPipeOptions } from '@nestjs/common';

import { validationExceptionFactory } from './validation-exception.factory';

/**
 * PRD §11: "DTOs whitelist accepted properties and reject unexpected fields."
 *
 * Exported rather than inlined in main.ts so tests can assert against the
 * options the application actually boots with.
 */
export const VALIDATION_PIPE_OPTIONS: ValidationPipeOptions = {
  // Strip any property with no decorator on the DTO.
  whitelist: true,
  // Reject rather than silently strip. This is what stops a client smuggling
  // userId into CreateFormDto (PRD §3) — a rejection, not a quiet drop that
  // looks to the caller like it worked.
  forbidNonWhitelisted: true,
  // Run @Type() conversions, so query params arrive as numbers and nested
  // DTOs become real class instances (which @ValidateNested requires).
  transform: true,
  transformOptions: { enableImplicitConversion: false },
  // Never echo the submitted value back in an error message — on a register
  // request that value is the password.
  validationError: { target: false, value: false },
  // Structured FieldError[] at 422 instead of an array of sentences at 400
  // (doc 06). Without this the client can show the message but not mark the
  // input it belongs to.
  exceptionFactory: validationExceptionFactory,
};
