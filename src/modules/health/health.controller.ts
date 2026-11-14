import { Controller, Get, HttpCode, HttpStatus, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';

import { Public } from '../../common/decorators/public.decorator';
import { SkipEnvelope } from '../../common/decorators/skip-envelope.decorator';
import { HealthService } from './health.service';
import type { ReadinessResult } from './health.service';

/**
 * PRD §12: two operational routes, counted separately from the 25 product
 * endpoints. They sit outside the product API in three ways — no /api/v1
 * prefix (doc 07 excludes them), no Swagger, and no response envelope — because
 * their consumer is an orchestrator, not a client of this API.
 *
 * @Public() is load-bearing: AuthModule registers JwtAuthGuard as a global
 * APP_GUARD, so without it both probes answer 401.
 */
@ApiExcludeController()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /**
   * Liveness: "is this process responsive?" — deliberately no I/O.
   *
   * If this checked the database, one transient Postgres failure would restart
   * every container at once, and they would all come back onto a database that
   * is still recovering.
   */
  @Public()
  @SkipEnvelope()
  @Get('live')
  @HttpCode(HttpStatus.OK)
  live(): { status: 'ok'; uptimeSeconds: number } {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  /**
   * Readiness: "can this instance serve traffic?" — an instance that cannot
   * reach Postgres cannot serve a single product endpoint. 503 so a load
   * balancer takes it out of rotation without restarting it.
   */
  @Public()
  @SkipEnvelope()
  @Get('ready')
  async ready(
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReadinessResult> {
    const result = await this.health.checkDatabase();

    res.status(
      result.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
    );
    // A probe must never be answered from a cache.
    res.setHeader('Cache-Control', 'no-store');

    return result;
  }
}
