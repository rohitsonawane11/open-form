import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AppConfigService } from './app-config.service';
import { envValidationSchema } from './env.validation';

/**
 * Global so no feature module has to import it to read a setting, and so there
 * is exactly one validated copy of the environment in the process.
 *
 * `AppConfigService` is exported rather than `ConfigService`: the point of this
 * module is that untyped `config.get('SOME_KEY')` calls do not spread through
 * the codebase.
 */
@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
      // No validationOptions: for a Joi schema @nestjs/config already defaults
      // to { abortEarly: false, allowUnknown: true } — every problem reported
      // at once, and unrelated process.env entries (PATH, the POSTGRES_* ones
      // docker-compose reads) left alone.
    }),
  ],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class AppConfigModule {}
