import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import { QueryFailedError } from 'typeorm';

import { AppConfigService } from '../../config/app-config.service';
import { getRequestId } from '../context/request-context';
import { ErrorCode } from '../errors/error-codes';
import type { ErrorCodeValue } from '../errors/error-codes';
import type { FieldError } from '../interfaces/field-error.interface';
import type {
  ApiResponse,
  ResponseMeta,
} from '../interfaces/api-response.interface';
import type { PostgresError } from '../types/postgres-error.type';

/**
 * body-parser rejects an oversized or malformed body with a plain Error that
 * carries an HTTP status rather than a Nest HttpException — so without this it
 * would fall through to the 500 branch and PRD §12's 413 would never be seen.
 */
interface BodyParserError extends Error {
  type: string;
  status: number;
}

const asBodyParserError = (error: unknown): BodyParserError | undefined => {
  if (!(error instanceof Error)) return undefined;

  const candidate = error as Partial<BodyParserError>;
  const isClientError =
    typeof candidate.type === 'string' &&
    typeof candidate.status === 'number' &&
    candidate.status >= 400 &&
    candidate.status < 500;

  return isClientError ? (error as BodyParserError) : undefined;
};

/** Status → code, for exceptions thrown without one (Nest's own, mostly). */
/** Widened to number so comparisons against a plain status are not enum comparisons. */
const PAYLOAD_TOO_LARGE: number = HttpStatus.PAYLOAD_TOO_LARGE;

const CODE_BY_STATUS: Record<number, ErrorCodeValue> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.EMAIL_NOT_VERIFIED,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.RESOURCE_CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ErrorCode.VALIDATION_FAILED,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
};

const isFieldError = (value: unknown): value is FieldError =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as FieldError).field === 'string' &&
  typeof (value as FieldError).rule === 'string' &&
  typeof (value as FieldError).message === 'string';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: AppConfigService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const response = host.switchToHttp().getResponse<unknown>();

    const bodyParserError = asBodyParserError(exception);

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : (bodyParserError?.status ?? HttpStatus.INTERNAL_SERVER_ERROR);

    const meta: ResponseMeta = {};
    // PRD §12: every error carries a requestId, so a user quoting one lets you
    // find the exact log line. Undefined outside a request (a startup failure).
    const requestId = getRequestId();
    if (requestId) meta.requestId = requestId;

    let message = 'Internal server error';
    let code: ErrorCodeValue = ErrorCode.INTERNAL_ERROR;

    if (bodyParserError) {
      code =
        status === PAYLOAD_TOO_LARGE
          ? ErrorCode.PAYLOAD_TOO_LARGE
          : ErrorCode.BAD_REQUEST;
      message =
        code === ErrorCode.PAYLOAD_TOO_LARGE
          ? 'Request body is too large.'
          : 'Request body could not be parsed.';
    } else if (exception instanceof ThrottlerException) {
      code = ErrorCode.RATE_LIMITED;
      message = exception.message;
    } else if (exception instanceof HttpException && status < 500) {
      code = CODE_BY_STATUS[status] ?? ErrorCode.BAD_REQUEST;
      message = exception.message;

      const details: unknown = exception.getResponse();

      if (details && typeof details === 'object') {
        const payload = details as {
          code?: unknown;
          message?: unknown;
          errors?: unknown;
        };

        // A DomainException carries its own code; otherwise keep the mapping.
        if (typeof payload.code === 'string') {
          code = payload.code as ErrorCodeValue;
        }

        if (typeof payload.message === 'string') {
          message = payload.message;
        } else if (Array.isArray(payload.message)) {
          const lines = payload.message.filter(
            (item): item is string => typeof item === 'string',
          );
          if (lines.length > 0) message = lines.join('; ');
        }

        // The point of this filter's rewrite: PRD §12's "optional field
        // errors" survive as objects. Previously only the joined strings made
        // it out, so a client could show the message but not mark the field.
        if (Array.isArray(payload.errors)) {
          const fieldErrors = payload.errors.filter(isFieldError);
          if (fieldErrors.length > 0) meta.errors = fieldErrors;
        }
      } else if (typeof details === 'string') {
        message = details;
      }
    }

    if (status >= 500) {
      // The name alone ("QueryFailedError") says nothing about what failed, so
      // log the message, the Postgres code/constraint/detail when there is
      // one, and the stack. Never `query`/`parameters` — that is where a
      // password hash or token would be sitting.
      const errorName = exception instanceof Error ? exception.name : 'Unknown';
      const cause =
        exception instanceof Error ? exception.message : String(exception);

      const pg =
        exception instanceof QueryFailedError
          ? (exception.driverError as PostgresError)
          : undefined;
      const pgDetail = pg
        ? ` [code=${pg.code ?? '?'}` +
          (pg.table ? ` table=${pg.table}` : '') +
          (pg.column ? ` column=${pg.column}` : '') +
          (pg.constraint ? ` constraint=${pg.constraint}` : '') +
          // `detail` carries "Failing row contains (...)" — every column
          // value, a password hash included. Dev only.
          (pg.detail && !this.config.isProduction()
            ? ` detail=${pg.detail}`
            : '') +
          ']'
        : '';

      this.logger.error(
        `HTTP ${status} [${requestId ?? 'no-request-id'}]: ${errorName}: ${cause}${pgDetail}`,
        exception instanceof Error ? exception.stack : undefined,
      );

      // Never the real reason: it may name a table, a constraint, or an
      // internal path. The log has it, correlated by requestId.
      message = 'An unexpected error occurred.';
    }

    meta.code = code;

    const body: ApiResponse<null> = {
      success: false,
      message,
      meta,
      data: null,
    };

    if (httpAdapter.isHeadersSent(response)) {
      httpAdapter.end(response);
      return;
    }

    httpAdapter.reply(response, body, status);
  }
}
