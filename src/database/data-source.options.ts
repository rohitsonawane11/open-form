import type { DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from './snake-naming.strategy';

/**
 * The postgres member of TypeORM's driver union.
 *
 * Narrowed deliberately: spreading the full union into
 * TypeOrmModule.forRootAsync widens `database` to every driver's type at once
 * (sql.js wants a Uint8Array), and the postgres narrowing is lost.
 */
type PostgresOptions = Extract<DataSourceOptions, { type: 'postgres' }>;

/**
 * One options builder shared by the Nest module and the TypeORM CLI.
 *
 * This sharing is the point: a CLI DataSource that drifts from the runtime
 * config generates migrations against a schema the application never uses,
 * and the difference only shows up on deploy.
 *
 * Takes `env` rather than AppConfigService because the CLI runs outside Nest
 * and has no injector.
 */
export const buildDataSourceOptions = (
  env: NodeJS.ProcessEnv,
): PostgresOptions => ({
  type: 'postgres',
  host: env.DB_HOST,
  port: parseInt(env.DB_PORT ?? '5432', 10),
  username: env.DB_USERNAME,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,

  // PRD §10: "Production uses migrations, not automatic schema
  // synchronization." False in EVERY environment, not just production — the
  // schema you develop against must be the schema migrations produce, or the
  // migrations are written blind and first tested on deploy.
  synchronize: false,

  logging: env.DB_LOGGING === 'true' ? ['query', 'error'] : ['error'],
  namingStrategy: new SnakeNamingStrategy(),

  entities: [__dirname + '/../modules/**/entities/*.entity.{ts,js}'],
  migrations: [__dirname + '/migrations/*.{ts,js}'],

  // Never on boot. Migrations are a deploy step (doc 19), so a crash-looping
  // container cannot half-apply one.
  migrationsRun: false,

  /**
   * node-postgres pool settings. Without this block the driver applies its
   * default of max=10 for the WHOLE process — every endpoint, every concurrent
   * request, sharing ten connections.
   *
   * Sized as (postgres max_connections - admin headroom) / app instances.
   * Postgres' own default is 100, so 30 leaves room for a few instances plus
   * psql. More instances means fewer each; the arithmetic is yours, not a
   * number to copy.
   */
  extra: {
    max: Number(env.DB_POOL_MAX ?? 30),
    // Fail fast rather than queue forever. Without this a saturated pool turns
    // into requests that hang until the client gives up — indistinguishable
    // from a hung server, and producing no error metric at all.
    connectionTimeoutMillis: 5000,
    // Hand idle connections back so a traffic spike does not leave 30 idle
    // Postgres backends per instance holding memory.
    idleTimeoutMillis: 30000,
  },
});
