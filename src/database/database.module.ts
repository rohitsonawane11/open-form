import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppConfigService } from '../config/app-config.service';
import { buildDataSourceOptions } from './data-source.options';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        // The shared builder supplies the things the CLI must agree on:
        // synchronize: false, the naming strategy, and the migrations glob.
        ...buildDataSourceOptions(process.env),
        // The connection itself comes from the typed getters, so at runtime
        // these are the validated and coerced values rather than raw strings.
        host: config.getDbHost(),
        port: config.getDbPort(),
        username: config.getDbUsername(),
        password: config.getDbPassword(),
        database: config.getDbName(),
        // Nest discovers entities from the modules that register them with
        // forFeature(); the glob in the options is only for the CLI.
        autoLoadEntities: true,
        // Fail rather than hang when Postgres is unreachable.
        retryAttempts: 3,
        retryDelay: 2000,
      }),
    }),
  ],
})
export class DatabaseModule {}
