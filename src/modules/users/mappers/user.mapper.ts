import type { UserResponseDto } from '../dto/user-response.dto';
import type { User } from '../entities/user.entity';

export class UserMapper {
  static toResponse(user: User): UserResponseDto {
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      status: user.status,
      createdAt: user.createdAt.toISOString(),
    };
  }
}
