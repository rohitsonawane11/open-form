import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { DataSource } from 'typeorm';

import { buildDataSourceOptions } from './data-source.options';

// The CLI runs outside Nest, so ConfigModule has not loaded .env for us.
loadEnv();

/**
 * Used only by the TypeORM CLI (`pnpm migration:generate|run|revert`).
 * The running application builds its options through DatabaseModule — both
 * call buildDataSourceOptions, so they cannot drift apart.
 */
export default new DataSource(buildDataSourceOptions(process.env));
