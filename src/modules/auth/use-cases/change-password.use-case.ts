import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';

import { DataSource } from 'typeorm';

import { UsersService } from '../../users/users.service';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { PasswordHelper } from '../../../common';
import NotificationService from '../../notification/notification.service';
import { SessionsService } from '../sessions.service';

@Injectable()
export class ChangePasswordUseCase {
  private readonly logger = new Logger(ChangePasswordUseCase.name);

  constructor(
    private usersService: UsersService,
    private notificationService: NotificationService,
    private sessionsService: SessionsService,
    private dataSource: DataSource,
  ) {}

  async execute(userId: string, dto: ChangePasswordDto): Promise<void> {
    if (dto.newPassword !== dto.confirmNewPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    // Not merely pointless: it would send a "your password was changed"
    // notice for a change that never happened.
    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException(
        'The new password must differ from the current one',
      );
    }

    const user = await this.usersService.findByIdWithPassword(userId);

    if (user === null) {
      // A valid token for a user who no longer exists — the same call
      // JwtStrategy makes.
      throw new UnauthorizedException();
    }

    // PRD §4 allows Google-only accounts, which have no password to verify
    // against. Without this, comparePassword would be handed null.
    if (user.password === null) {
      throw new BadRequestException(
        'This account signs in with Google and has no password',
      );
    }

    const isCurrentPasswordValid = await PasswordHelper.comparePassword(
      dto.currentPassword,
      user.password,
    );

    if (!isCurrentPasswordValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const hashedPassword = await PasswordHelper.hashPassword(dto.newPassword);

    // Two writes now, so they need a transaction: a new password that did not
    // end the old sessions is worse than no change at all.
    await this.dataSource.transaction(async (manager) => {
      await this.usersService.updatePassword(userId, hashedPassword, manager);

      // PRD §4. This signs the caller out of their own session too — without
      // a session id in the access token there is no way to spare it, and
      // logging everyone out is the safe direction to err in. Their current
      // access token keeps working until it expires (up to 15 minutes).
      await this.sessionsService.revokeAllForUser(userId, manager);
    });

    this.logger.log(`Password changed for user ${userId}`);

    // Logged and swallowed: the password is already changed, so a mail
    // provider outage must not report the change as failed.
    try {
      await this.notificationService.sendEmail(
        user.email,
        'Your OpenForm password was changed',
        `<p>Hi ${user.firstName},</p>
         <p>Your OpenForm password was just changed. If this wasn't you, reset your password immediately.</p>`,
      );
    } catch (error: unknown) {
      this.logger.error(
        `Password-change email to user ${userId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
