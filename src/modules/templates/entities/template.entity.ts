import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../../database/base.entity';
import type {
  FormSchema,
  FormSettings,
} from '../../forms/types/form-schema.types';

/** Groups the gallery. Lowercase snake per PRD §10's enum convention. */
export enum TemplateCategory {
  SUPPORT = 'support',
  FEEDBACK = 'feedback',
  HR = 'hr',
  EVENTS = 'events',
  OTHER = 'other',
}

/**
 * A ready-made starting point for a form — "Customer care request",
 * "Event RSVP".
 *
 * Deliberately has no owner column. This is one catalogue shared by every
 * user, seeded by migration, and the API over it is read-only: with no role
 * concept in the system (PRD §3 rules out RBAC), a writable shared table would
 * let any authenticated user edit or delete what everyone else sees.
 *
 * A template is copied, never referenced. `FormsService.create` deep-clones
 * `schema` into the new form's draft, so editing a template later has no
 * effect on forms already created from it.
 */
@Entity('templates')
@Index('idx_templates_category_sort_order_id', ['category', 'sortOrder', 'id'])
export class Template extends BaseEntity {
  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({
    type: 'enum',
    enum: TemplateCategory,
    default: TemplateCategory.OTHER,
  })
  category: TemplateCategory;

  /**
   * Copied wholesale into a new form's `draftSchema`.
   *
   * The default is written exactly as Postgres renders a jsonb default — keys
   * ordered by length then alphabetically, with ": " separators. TypeORM
   * compares this literal as a STRING when diffing, so any other spelling
   * makes every `migration:generate` emit an identical no-op migration.
   */
  @Column({
    type: 'jsonb',
    default: () => `'{"fields": [], "schemaVersion": 1}'`,
  })
  schema: FormSchema;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  settings: FormSettings;

  /** Curator-controlled gallery order; ties break on id. */
  @Column({ type: 'int', default: 0 })
  sortOrder: number;
}
