import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { UsersService } from '../../users/users.service';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { AuthToken, AuthTokenPurpose } from '../entities/auth-token.entity';
import { PasswordHelper, TokenHelper } from '../../../common';
import NotificationService from '../../notification/notification.service';
import { SessionsService } from '../sessions.service';

@Injectable()
export class ResetPasswordUseCase {
  private readonly logger = new Logger(ResetPasswordUseCase.name);

  constructor(
    private usersService: UsersService,
    private dataSource: DataSource,
    private notificationService: NotificationService,
    private sessionsService: SessionsService,
  ) {}

  async execute(dto: ResetPasswordDto): Promise<void> {
    // Safe to be specific about: it says nothing about the token.
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    // Unknown, expired, already consumed and "that account has no password"
    // all throw THIS — built once so the wording cannot drift apart. A
    // specific message would confirm a token existed, and when.
    const invalidToken = () =>
      new BadRequestException('This reset link is invalid or has expired');

    const tokenHash = TokenHelper.hashToken(dto.token);
    const hashedPassword = await PasswordHelper.hashPassword(dto.password);
    const user = await this.dataSource.transaction(async (manager) => {
      const record = await manager
        .createQueryBuilder(AuthToken, 'token')
        // tokenHash is `select: false`, so it has to be asked for.
        .addSelect('token.tokenHash')
        .where('token.token_hash = :tokenHash', { tokenHash })
        // Without the purpose clause, an email-verification token would be
        // redeemable as a password reset once that flow lands.
        .andWhere('token.purpose = :purpose', {
          purpose: AuthTokenPurpose.PASSWORD_RESET,
        })
        .setLock('pessimistic_write')
        .getOne();

      // The lock above is what makes single-use hold: a second request blocks
      // here until the first commits, then reads consumedAt already set.
      if (
        record === null ||
        record.consumedAt !== null ||
        record.expiresAt <= new Date()
      ) {
        throw invalidToken();
      }

      const user = await this.usersService.findByIdWithPassword(
        record.userId,
        manager,
      );

      if (user === null) {
        throw invalidToken();
      }

      // PRD §4: a Google-only account must not gain a password this way.
      // Deliberately the same error as above — a distinct message would tell
      // anyone holding a token what kind of account it belongs to.
      if (user.password === null) {
        throw invalidToken();
      }

      // Consumed and rewritten together: a failed password write must not
      // leave the token burned.
      await manager.update(AuthToken, record.id, { consumedAt: new Date() });
      await this.usersService.updatePassword(user.id, hashedPassword, manager);

      // PRD §4: "Successful password reset revokes existing sessions." The
      // whole point of a reset is that someone else may hold the credentials
      // — leaving their refresh cookie working would defeat it.
      await this.sessionsService.revokeAllForUser(user.id, manager);

      return user;
    });

    // The id only — the token is a live credential until consumed.
    this.logger.log(`Password reset completed for user ${user.id}`);

    try {
      await this.notificationService.sendEmail(
        user.email,
        'Your OpenForm password was changed',
        `<p>Hi ${user.firstName},</p>
         <p>Your OpenForm password was just reset. If this wasn't you, reset it again immediately.</p>`,
      );
    } catch (error: unknown) {
      this.logger.error(
        `Password-reset confirmation email to user ${user.id} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
