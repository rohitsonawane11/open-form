import { Injectable, StreamableFile } from '@nestjs/common';
import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map } from 'rxjs';
import type { Observable } from 'rxjs';
import { SKIP_ENVELOPE_KEY } from '../decorators/skip-envelope.decorator';
import { ResponsePayload } from '../helpers/response.helper';
import type { ApiResponse } from '../interfaces/api-response.interface';

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<unknown>,
  ): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    // Health probes and other non-product responses own their body shape. The
    // envelope would not just be noise there — it hard-codes success: true,
    // which on a 503 readiness failure contradicts the status line.
    const skipEnvelope = this.reflector.getAllAndOverride<boolean>(
      SKIP_ENVELOPE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (skipEnvelope) {
      return next.handle();
    }

    const response = context
      .switchToHttp()
      .getResponse<{ statusCode: number }>();

    return next.handle().pipe(
      map((value: unknown) => {
        if (value instanceof StreamableFile) {
          return value;
        }

        if (response.statusCode === 204 || response.statusCode === 304) {
          return undefined;
        }

        const payload: ResponsePayload<unknown> =
          value instanceof ResponsePayload ? value : new ResponsePayload(value);

        const body: ApiResponse<unknown> = {
          success: true,
          message: payload.options.message ?? 'Request successful',
          meta: payload.options.meta ?? {},
          data: payload.data ?? null,
        };

        return body;
      }),
    );
  }
}
