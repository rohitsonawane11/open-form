import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../database/base.entity';
import { User } from '../../users/entities/user.entity';

/**
 * One row per login. The refresh token in the user's cookie is the key to this
 * row, and this row is the only thing that makes the token valid — so revoking
 * it here revokes the token everywhere.
 *
 * No rotation yet: the same refresh token stays valid until it expires or is
 * revoked. The honest cost is that a stolen cookie works for its full 30 days.
 * docs/22-auth-schema.md §4 describes the rotating upgrade; the columns here
 * are a subset of that design, so adding family_id / rotated_at later is an
 * addition rather than a rewrite.
 */
@Entity('sessions')
@Index('idx_sessions_user_id_expires_at', ['userId', 'expiresAt'])
export class Session extends BaseEntity {
  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id' })
  user: User;

  /**
   * SHA-256 of the token in the cookie. The raw value is never stored, so a
   * dump of this table yields nothing anyone could log in with.
   *
   * `select: false`, like every other credential column here.
   */
  @Index('uq_sessions_refresh_token_hash', { unique: true })
  @Column({ type: 'varchar', length: 64, select: false })
  refreshTokenHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  /** Set by logout. Null means the session is still usable. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** Coarse evidence for a future "your sessions" screen. Not an audit log. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  userAgent: string | null;

  /** The three conditions in one place, so no call site re-spells them. */
  get isActive(): boolean {
    return this.revokedAt === null && this.expiresAt > new Date();
  }
}
