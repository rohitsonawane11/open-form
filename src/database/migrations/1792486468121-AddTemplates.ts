import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTemplates1792486468121 implements MigrationInterface {
  name = 'AddTemplates1792486468121';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."templates_category_enum" AS ENUM('support', 'feedback', 'hr', 'events', 'other')`,
    );
    await queryRunner.query(
      `CREATE TABLE "templates" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP WITH TIME ZONE, "title" character varying(200) NOT NULL, "description" text, "category" "public"."templates_category_enum" NOT NULL DEFAULT 'other', "schema" jsonb NOT NULL DEFAULT '{"fields": [], "schemaVersion": 1}', "settings" jsonb NOT NULL DEFAULT '{}', "sort_order" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_515948649ce0bbbe391de702ae5" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_templates_category_sort_order_id" ON "templates"  ("category", "sort_order", "id") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."idx_templates_category_sort_order_id"`,
    );
    await queryRunner.query(`DROP TABLE "templates"`);
    await queryRunner.query(`DROP TYPE "public"."templates_category_enum"`);
  }
}
