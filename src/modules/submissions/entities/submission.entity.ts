import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Form } from '../../forms/entities/form.entity';
import type { PublishedSnapshot } from '../../forms/types/form-schema.types';

export type SubmissionAnswers = Record<string, string | string[]>;

/**
 * PRD §10 gives submissions `created_at` but no `updated_at`: a response is
 * immutable once accepted. That is why this does NOT extend BaseEntity — there
 * is no `updatedAt` to maintain and no soft delete, because PRD §9 makes
 * deletion permanent ("Response count is retained submissions, so deletion
 * decreases it").
 */
@Entity('submissions')
@Index('idx_submissions_form_id_created_at_id', ['formId', 'createdAt', 'id'])
export class Submission {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  formId: string;

  @ManyToOne(() => Form, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'form_id' })
  form: Form;

  /** PRD §7: JSONB answers, keyed by stable field ID. */
  @Column({ type: 'jsonb' })
  answers: SubmissionAnswers;

  /**
   * PRD §7: "Each response stores the snapshot used to validate it, preserving
   * old labels/options after republishing."
   *
   * The duplication is the design, not an oversight. Without it, renaming an
   * option after publication silently rewrites the meaning of every past
   * answer that referenced it.
   */
  @Column({ type: 'jsonb' })
  schemaSnapshot: PublishedSnapshot;

  @Column({ type: 'int' })
  publicationVersion: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
