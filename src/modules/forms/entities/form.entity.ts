import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../database/base.entity';
import { User } from '../../users/entities/user.entity';
import type {
  FormSchema,
  FormSettings,
  PublishedSnapshot,
} from '../types/form-schema.types';

export enum FormStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
}

@Entity('forms')
@Index('idx_forms_created_by_updated_at_id', ['createdBy', 'updatedAt', 'id'])
export class Form extends BaseEntity {
  @ManyToOne(() => User, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'created_by' })
  user: User;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Index('uq_forms_slug', { unique: true })
  @Column({ type: 'varchar', length: 32 })
  slug: string;

  @Column({ type: 'enum', enum: FormStatus, default: FormStatus.DRAFT })
  status: FormStatus;
  @Column({
    type: 'jsonb',
    name: 'draft_schema',
    // Written exactly as Postgres renders a jsonb default — keys ordered by
    // length then alphabetically, with ": " separators. TypeORM compares this
    // literal as a STRING when diffing, so any other spelling makes every
    // `migration:generate` emit an identical no-op migration forever.
    default: () => `'{"fields": [], "schemaVersion": 1}'`,
  })
  draftSchema: FormSchema;

  @Column({ type: 'jsonb', name: 'draft_settings', default: () => `'{}'` })
  draftSettings: FormSettings;

  @Column({ type: 'int', name: 'draft_revision', default: 0 })
  draftRevision: number;

  @Column({ type: 'jsonb', name: 'published_snapshot', nullable: true })
  publishedSnapshot: PublishedSnapshot | null;

  @Column({ type: 'int', name: 'publication_version', default: 0 })
  publicationVersion: number;

  @Column({ type: 'timestamptz', name: 'published_at', nullable: true })
  publishedAt: Date | null;

  @Column({ type: 'uuid' })
  createdBy: string;

  @Column()
  updatedBy: string;
  @Column({ nullable: true, default: null })
  deletedBy: string;

  get isPublished(): boolean {
    return (
      this.status === FormStatus.PUBLISHED && this.publishedSnapshot !== null
    );
  }
}
