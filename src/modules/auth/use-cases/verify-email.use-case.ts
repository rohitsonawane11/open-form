import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { UsersService } from '../../users/users.service';
import { VerifyEmailDto } from '../dto/verify-email.dto';
import { AuthToken, AuthTokenPurpose } from '../entities/auth-token.entity';
import { TokenHelper } from '../../../common';

@Injectable()
export class VerifyEmailUseCase {
  private readonly logger = new Logger(VerifyEmailUseCase.name);

  constructor(
    private usersService: UsersService,
    private dataSource: DataSource,
  ) {}

  async execute(dto: VerifyEmailDto): Promise<void> {
    // Unknown, expired and already-consumed all throw THIS. frontend-spec.md
    // §6.1 depends on the server not distinguishing invalid from expired, and
    // a distinct message would confirm a token existed.
    const invalidToken = () =>
      new BadRequestException(
        'This verification link is invalid or has expired',
      );

    const tokenHash = TokenHelper.hashToken(dto.token);

    await this.dataSource.transaction(async (manager) => {
      const record = await manager
        .createQueryBuilder(AuthToken, 'token')
        // tokenHash is `select: false`, so it has to be asked for.
        .addSelect('token.tokenHash')
        .where('token.token_hash = :tokenHash', { tokenHash })
        // Load-bearing: without it a password-reset token would be redeemable
        // as an email verification.
        .andWhere('token.purpose = :purpose', {
          purpose: AuthTokenPurpose.EMAIL_VERIFICATION,
        })
        .setLock('pessimistic_write')
        .getOne();

      // Strict single-use, even for an already-verified user — the lock means
      // a second concurrent click blocks here, then reads consumedAt set.
      if (
        record === null ||
        record.consumedAt !== null ||
        record.expiresAt <= new Date()
      ) {
        throw invalidToken();
      }

      // Together: a failed verification must not burn the token.
      await manager.update(AuthToken, record.id, { consumedAt: new Date() });
      await this.usersService.markEmailVerified(record.userId, manager);

      this.logger.log(`Email verified for user ${record.userId}`);
    });
  }
}
