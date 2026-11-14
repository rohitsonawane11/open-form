import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Runs before every other migration: the UUID primary keys PRD §10 requires
 * cannot be created without the functions these provide.
 *
 * Both are needed. TypeORM's @PrimaryGeneratedColumn('uuid') emits
 * `DEFAULT uuid_generate_v4()`, which is uuid-ossp — pgcrypto's
 * `gen_random_uuid()` is a different function. Installing only pgcrypto works
 * on a machine where uuid-ossp happens to be present already (an earlier
 * `synchronize` run installs it) and fails on a genuinely empty database with
 * "function uuid_generate_v4() does not exist".
 */
export class InitExtensions1763000000000 implements MigrationInterface {
  name = 'InitExtensions1763000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  }

  public async down(): Promise<void> {
    // Deliberately a no-op. Dropping the extension would break any other
    // schema in the same database that depends on it, and reverting one
    // migration should not be able to do that.
  }
}
