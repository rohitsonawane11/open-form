import type { UserStatus } from '../entities/user.entity';

/**
 * PRD §4: "Never return password/token hashes in API serialization."
 *
 * Deliberately omits `password`, `normalizedEmail` and the raw
 * `emailVerifiedAt` — the client needs the boolean, not the timestamp.
 */
export class UserResponseDto {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  emailVerified: boolean;
  status: UserStatus;
  createdAt: string;
}
