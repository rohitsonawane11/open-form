import { Module } from '@nestjs/common';

import { ApiResponseModule } from './common/api-response.module';
import { AppConfigModule } from './config/config.module';
import { AppConfigService } from './config/app-config.service';
import { ThrottlingModule } from './common/throttling/throttling.module';

// import { AppController } from './app.controller';
// import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { UsersModule } from './modules/users/users.module';
import { FormsModule } from './modules/forms/forms.module';
import { SubmissionsModule } from './modules/submissions/submissions.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { LoggerModule } from 'nestjs-pino';
// import { MailModule } from './modules/mail/mail.module';
import { HealthModule } from './modules/health/health.module';
import { NotificationModule } from './modules/notification/notification.module';
import { AuthModule } from './modules/auth/auth.module';
import { PrometheusModule } from './modules/prometheus/prometheus.module';

@Module({
  imports: [
    AppConfigModule,
    // pino writes newline-delimited JSON, which is right for a log collector
    // and unreadable in a terminal. In dev we pipe it through pino-pretty for
    // colour and a human timestamp; in production the raw JSON stays.
    // forRootAsync rather than forRoot so the level and the dev/prod split
    // come from AppConfigService like everything else, instead of being the
    // last two raw process.env reads in the codebase.
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.getLogLevel(),
          // An orchestrator polls /health/ready every few seconds forever.
          // Those lines carry no information and would bury everything that
          // does.
          autoLogging: {
            ignore: (req) => req.url?.startsWith('/health') ?? false,
          },
          // Never let a token or cookie reach the log.
          redact: ['req.headers.authorization', 'req.headers.cookie'],
          // The req/res objects are hidden from the pretty output, so put the
          // bit that matters — method, path, status — into the message itself.
          customSuccessMessage: (req, res) =>
            `${req.method} ${req.url} ${res.statusCode}`,
          customErrorMessage: (req, res, err) =>
            `${req.method} ${req.url} ${res.statusCode} ${err.message}`,
          transport: config.isProduction()
            ? undefined
            : {
                target: 'pino-pretty',
                options: {
                  colorize: true,
                  singleLine: true,
                  translateTime: 'SYS:HH:MM:ss.l',
                  // context is already in messageFormat; req/res are
                  // summarised in the message line.
                  // `err` on a 5xx is pino-http's synthetic "failed with
                  // status code N" — a stack through pino's own internals,
                  // not the real failure. The exception filter logs that.
                  ignore: 'pid,hostname,context,req,res,err',
                  messageFormat: '{context} {msg}',
                },
              },
        },
      }),
    }),
    ThrottlingModule,
    DatabaseModule,
    ApiResponseModule,
    UsersModule,
    TemplatesModule,
    FormsModule,
    SubmissionsModule,
    // MailModule,
    HealthModule,
    NotificationModule,
    AuthModule,
    PrometheusModule,
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
