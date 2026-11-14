import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

import { runWithRequestContext } from '../context/request-context';

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * An inbound id is honoured only if it looks like one. The value is echoed in
 * a response header and attached to every log line, so an unvalidated one is a
 * header- and log-injection vector.
 */
const SAFE_REQUEST_ID = /^[\w-]{8,128}$/;

/**
 * Registered in main.ts with `app.use()` rather than through a module's
 * MiddlewareConsumer, because it has to run before the BODY PARSER: an
 * oversized body is rejected by the parser, and module middleware runs after
 * it — so the one error most worth correlating would have had no requestId.
 *
 * Middleware rather than an interceptor for the same reason at the other end:
 * middleware runs before guards, so a 401 from JwtAuthGuard still carries one.
 */
export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const inbound = req.headers[REQUEST_ID_HEADER];
  const candidate = Array.isArray(inbound) ? inbound[0] : inbound;

  const requestId =
    candidate && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();

  res.setHeader(REQUEST_ID_HEADER, requestId);

  runWithRequestContext({ requestId }, () => next());
}
