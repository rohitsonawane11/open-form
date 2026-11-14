import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1792481791781 implements MigrationInterface {
  name = 'InitialSchema1792481791781';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP WITH TIME ZONE, "first_name" character varying NOT NULL, "last_name" character varying NOT NULL, "email" character varying(320) NOT NULL, "normalized_email" character varying(320) NOT NULL, "password" character varying(255), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_users_normalized_email" ON "users"  ("normalized_email") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."forms_status_enum" AS ENUM('draft', 'published')`,
    );
    await queryRunner.query(
      `CREATE TABLE "forms" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP WITH TIME ZONE, "title" character varying(200) NOT NULL, "description" text, "slug" character varying(32) NOT NULL, "status" "public"."forms_status_enum" NOT NULL DEFAULT 'draft', "draft_schema" jsonb NOT NULL DEFAULT '{"schemaVersion":1,"fields":[]}', "draft_settings" jsonb NOT NULL DEFAULT '{}', "draft_revision" integer NOT NULL DEFAULT '0', "published_snapshot" jsonb, "publication_version" integer NOT NULL DEFAULT '0', "published_at" TIMESTAMP WITH TIME ZONE, "created_by" uuid NOT NULL, "updated_by" character varying NOT NULL, "deleted_by" character varying, CONSTRAINT "PK_ba062fd30b06814a60756f233da" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_forms_slug" ON "forms"  ("slug") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_forms_created_by_updated_at_id" ON "forms"  ("created_by", "updated_at", "id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "submissions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "form_id" uuid NOT NULL, "answers" jsonb NOT NULL, "schema_snapshot" jsonb NOT NULL, "publication_version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_10b3be95b8b2fb1e482e07d706b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_submissions_form_id_created_at_id" ON "submissions"  ("form_id", "created_at", "id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "submission_idempotency" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "form_id" uuid NOT NULL, "key_hash" character varying(64) NOT NULL, "payload_hash" character varying(64) NOT NULL, "submission_id" uuid, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_submission_idempotency_form_key" UNIQUE ("form_id", "key_hash"), CONSTRAINT "PK_188b8bec8cf0f909f909949ce45" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_submission_idempotency_expires_at" ON "submission_idempotency"  ("expires_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "forms" ADD CONSTRAINT "FK_9d51c393dea8ee5d2751b50038a" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "submissions" ADD CONSTRAINT "FK_82318f9579f8f3df8480d46990f" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "submission_idempotency" ADD CONSTRAINT "FK_6811911f2c7ae82bfdf3710a632" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "submission_idempotency" ADD CONSTRAINT "FK_19495df124e31f844fb2c8e6a92" FOREIGN KEY ("submission_id") REFERENCES "submissions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "submission_idempotency" DROP CONSTRAINT "FK_19495df124e31f844fb2c8e6a92"`,
    );
    await queryRunner.query(
      `ALTER TABLE "submission_idempotency" DROP CONSTRAINT "FK_6811911f2c7ae82bfdf3710a632"`,
    );
    await queryRunner.query(
      `ALTER TABLE "submissions" DROP CONSTRAINT "FK_82318f9579f8f3df8480d46990f"`,
    );
    await queryRunner.query(
      `ALTER TABLE "forms" DROP CONSTRAINT "FK_9d51c393dea8ee5d2751b50038a"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_submission_idempotency_expires_at"`,
    );
    await queryRunner.query(`DROP TABLE "submission_idempotency"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_submissions_form_id_created_at_id"`,
    );
    await queryRunner.query(`DROP TABLE "submissions"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_forms_created_by_updated_at_id"`,
    );
    await queryRunner.query(`DROP INDEX "public"."uq_forms_slug"`);
    await queryRunner.query(`DROP TABLE "forms"`);
    await queryRunner.query(`DROP TYPE "public"."forms_status_enum"`);
    await queryRunner.query(`DROP INDEX "public"."uq_users_normalized_email"`);
    await queryRunner.query(`DROP TABLE "users"`);
  }
}
