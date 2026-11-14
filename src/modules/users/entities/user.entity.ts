import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../../database/base.entity';

/** PRD §10: lower_snake_case enum values. */
export enum UserStatus {
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
}

@Entity('users')
export class User extends BaseEntity {
  @Column({ type: 'varchar', name: 'first_name' })
  firstName: string;

  @Column({ type: 'varchar', name: 'last_name' })
  lastName: string;

  @Column({ type: 'varchar', length: 320 })
  email: string;

  @Index('uq_users_normalized_email', { unique: true })
  @Column({ type: 'varchar', name: 'normalized_email', length: 320 })
  normalizedEmail: string;

  /**
   * `select: false` so it never arrives by accident — a query has to ask for
   * it explicitly (see UsersService.findByEmailWithPassword).
   *
   * Nullable because PRD §4 allows Google-only accounts, which never have one.
   */
  @Column({
    type: 'varchar',
    name: 'password',
    length: 255,
    nullable: true,
    select: false,
  })
  password: string | null;

  /**
   * PRD §4: "Unverified users can sign in, inspect their account, resend
   * verification and log out. Form/response management requires verified
   * email." Null until verified; the timestamp is kept rather than a boolean
   * so "when" is answerable.
   */
  @Column({ type: 'timestamptz', name: 'email_verified_at', nullable: true })
  emailVerifiedAt: Date | null;

  /**
   * PRD §4: "Validate user/session active state on authenticated requests."
   * Checked by JwtStrategy, so suspending an account takes effect on the next
   * request rather than when their access token happens to expire.
   */
  @Column({ type: 'enum', enum: UserStatus, default: UserStatus.ACTIVE })
  status: UserStatus;

  get isEmailVerified(): boolean {
    return this.emailVerifiedAt !== null;
  }
}
