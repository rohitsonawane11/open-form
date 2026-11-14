import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { Form } from '../../forms/entities/form.entity';
import { Submission } from './submission.entity';

/**
 * PRD §8: "Support optional Idempotency-Key scoped to form for 24 hours. Store
 * key/payload hash and original response result: same key/payload returns
 * previous success; changed payload returns 409."
 *
 * Scoped to the form by the unique constraint, so the same key used against
 * two different forms is two independent records.
 */
@Entity('submission_idempotency')
@Unique('uq_submission_idempotency_form_key', ['formId', 'keyHash'])
@Index('idx_submission_idempotency_expires_at', ['expiresAt'])
export class SubmissionIdempotency {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  formId: string;

  @ManyToOne(() => Form, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'form_id' })
  form: Form;

  /** SHA-256 of the client's Idempotency-Key. PRD §11: the key is never logged. */
  @Column({ type: 'varchar', length: 64 })
  keyHash: string;

  /** SHA-256 of the canonical request body. */
  @Column({ type: 'varchar', length: 64 })
  payloadHash: string;

  @Column({ type: 'uuid', nullable: true })
  submissionId: string | null;

  /**
   * CASCADE so deleting a response also drops the key that points at it —
   * otherwise a retry would replay a receipt for a submission the owner
   * removed (PRD §9).
   */
  @ManyToOne(() => Submission, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'submission_id' })
  submission: Submission | null;

  /** PRD §8: 24 hours. */
  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
