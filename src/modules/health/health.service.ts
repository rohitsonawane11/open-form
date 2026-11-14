import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export interface ReadinessResult {
  status: 'ok' | 'error';
  db: 'up' | 'down';
  latencyMs?: number;
  error?: string;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /** A hung connection must not hang the probe. */
  private static readonly TIMEOUT_MS = 2000;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async checkDatabase(): Promise<ReadinessResult> {
    const startedAt = process.hrtime.bigint();

    try {
      await this.withTimeout(
        this.dataSource.query('SELECT 1'),
        HealthService.TIMEOUT_MS,
      );

      return {
        status: 'ok',
        db: 'up',
        // ns -> ms, kept to one decimal place.
        latencyMs:
          Math.round(Number(process.hrtime.bigint() - startedAt) / 1e5) / 10,
      };
    } catch (error: unknown) {
      // Log the real reason; return a generic one. This endpoint is
      // unauthenticated, and driver errors carry host names, user names and
      // sometimes the connection string.
      this.logger.error(
        `health.db.failed: ${HealthService.describe(error)}`,
        error instanceof Error ? error.stack : undefined,
      );

      return { status: 'error', db: 'down', error: 'Database unreachable' };
    }
  }

  /**
   * A refused connection arrives as an AggregateError whose own `message` is
   * empty — the real causes are in `errors[]`, and the code is a own-property.
   * Logging `error.message` alone would record a blank reason, which is the
   * one thing this log line exists to prevent.
   */
  private static describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error);

    const parts = [error.name];

    const code: unknown = (error as { code?: unknown }).code;
    if (typeof code === 'string') parts.push(code);

    if (error.message) parts.push(error.message);

    if (error instanceof AggregateError) {
      const causes = error.errors
        .map((cause: unknown) =>
          cause instanceof Error ? cause.message : String(cause),
        )
        .filter((message) => message.length > 0);

      if (causes.length > 0) parts.push(causes.join('; '));
    }

    return parts.join(' ');
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Health check timed out after ${ms}ms`)),
        ms,
      );

      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }
}
