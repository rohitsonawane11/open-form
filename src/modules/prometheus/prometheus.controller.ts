// src/modules/prometheus/prometheus.controller.ts
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common';
import { PrometheusService } from './prometheus.service';

@Controller('metrics')
export class PrometheusController {
  constructor(private readonly prometheusService: PrometheusService) {}

  /**
   * @Public because Prometheus presents no credentials. Chapter 13 §1 deals
   * with the consequence: on a public interface this endpoint hands anyone
   * your route inventory, traffic volumes and process uptime.
   *
   * @Res() without passthrough bypasses the global ResponseInterceptor, which
   * would otherwise wrap this in {success, data} and make it unparseable to
   * Prometheus. @SkipEnvelope() would express that intent more clearly, but
   * manual res.send() already achieves it.
   */
  @Public()
  @Get()
  async getMetrics(@Res() res: Response): Promise<void> {
    res.setHeader('Content-Type', this.prometheusService.getContentType());
    res.send(await this.prometheusService.getMetrics());
  }
}
