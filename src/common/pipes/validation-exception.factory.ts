import { HttpStatus } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

import { DomainException } from '../errors/domain.exception';
import { ErrorCode } from '../errors/error-codes';
import type { FieldError } from '../interfaces/field-error.interface';

/**
 * Flattens class-validator's nested errors into FieldError[], keeping the real
 * property path.
 *
 * ValidationPipe's default is an array of English sentences, which a client
 * can display but cannot act on — it has no reliable way to tell which input
 * to mark. `fields.0.options.1.label` does.
 */
const flatten = (errors: ValidationError[], parent = ''): FieldError[] =>
  errors.flatMap((error) => {
    const path = parent ? `${parent}.${error.property}` : error.property;

    const own = Object.entries(error.constraints ?? {}).map(
      ([rule, message]): FieldError => ({ field: path, rule, message }),
    );

    const nested = error.children?.length ? flatten(error.children, path) : [];

    return [...own, ...nested];
  });

/**
 * PRD §12 and doc 06's status table: validation failures are 422, not 400.
 *
 * A body that parsed but does not satisfy the contract is well-formed and
 * understood — it is the content that is wrong. This keeps DTO failures and
 * schema-driven answer failures on one status, so a client has one branch.
 */
export const validationExceptionFactory = (
  errors: ValidationError[],
): DomainException => {
  const fieldErrors = flatten(errors);

  return new DomainException(
    ErrorCode.VALIDATION_FAILED,
    HttpStatus.UNPROCESSABLE_ENTITY,
    fieldErrors[0]?.message ?? 'Request validation failed.',
    fieldErrors,
  );
};
