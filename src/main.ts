import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';
import { VALIDATION_PIPE_OPTIONS } from './common/pipes/validation.options';
import { AppConfigService } from './config/app-config.service';
import { metricsMiddleware } from './common/middleware/request-id.middleware';
import { PrometheusService } from './modules/prometheus/prometheus.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });

  app.useLogger(app.get(Logger));

  const config = app.get(AppConfigService);
  const isProduction = config.isProduction();

  // app.use(requestIdMiddleware);

  if (config.getTrustProxy()) {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      contentSecurityPolicy: isProduction ? undefined : false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  const maxBodyBytes = config.getMaxBodyBytes();
  app.useBodyParser('json', { limit: maxBodyBytes });
  app.useBodyParser('urlencoded', { limit: maxBodyBytes, extended: true });

  app.use(cookieParser());

  app.enableCors({
    origin: [config.getFrontendUrl()],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'Idempotency-Key',
    ],

    exposedHeaders: ['X-Request-Id', 'Content-Disposition'],
    maxAge: 86_400,
  });

  app.setGlobalPrefix('api/v1', {
    exclude: ['health/live', 'health/ready'],
  });

  app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
  app.use(metricsMiddleware(app.get(PrometheusService)));

  // TODO: doc 09 registers Swagger here, for non-production only.

  app.enableShutdownHooks();

  await app.listen(config.getPort());
}

void bootstrap();
