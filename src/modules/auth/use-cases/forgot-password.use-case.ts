import { Injectable, Logger } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';

import { UsersService } from '../../users/users.service';
import { UserStatus } from '../../users/entities/user.entity';
import { ForgotPasswordDto } from '../dto/forgot-password.dto';
import { AuthToken, AuthTokenPurpose } from '../entities/auth-token.entity';
import { TokenHelper } from '../../../common';
import { AppConfigService } from '../../../config/app-config.service';
import NotificationService from '../../notification/notification.service';

@Injectable()
export class ForgotPasswordUseCase {
  private readonly logger = new Logger(ForgotPasswordUseCase.name);

  constructor(
    private usersService: UsersService,
    private dataSource: DataSource,
    private notificationService: NotificationService,
    private config: AppConfigService,
  ) {}

  /**
   * PRD §4: "Password-reset requests respond neutrally."
   *
   * Returns void on every path and throws nothing the caller could tell apart:
   * a real account, an unknown address and a Google-only account must all come
   * back identical, or this endpoint becomes an account-enumeration oracle.
   */
  async execute(dto: ForgotPasswordDto): Promise<void> {
    // findByEmailWithPassword, not findByEmail: the password column is
    // `select: false`, and whether it is null is how a Google-only account is
    // recognised below.
    const user = await this.usersService.findByEmailWithPassword(dto.email);

    if (user === null) {
      return;
    }

    // PRD §4: a Google-only account must not gain a password through the reset
    // flow — otherwise anyone able to receive mail at that address could bolt
    // one onto an OAuth account.
    if (user.password === null || user.status !== UserStatus.ACTIVE) {
      return;
    }

    const { token, hash } = TokenHelper.generate();
    const expiresAt = new Date(
      Date.now() + this.config.getPasswordResetTtlMinutes() * 60 * 1000,
    );

    await this.dataSource.transaction(async (manager) => {
      // One live link at a time. Requesting a new reset retires the previous
      // one, so an older email that leaks later is already worthless.
      await manager.update(
        AuthToken,
        {
          userId: user.id,
          purpose: AuthTokenPurpose.PASSWORD_RESET,
          consumedAt: IsNull(),
        },
        { consumedAt: new Date() },
      );

      await manager.save(
        manager.create(AuthToken, {
          userId: user.id,
          purpose: AuthTokenPurpose.PASSWORD_RESET,
          tokenHash: hash,
          expiresAt,
          consumedAt: null,
        }),
      );
    });

    // The userId only. The link IS the credential, so neither it nor the token
    // may reach the logs.
    this.logger.log(`Password reset requested for user ${user.id}`);

    const link = `${this.config.getFrontendUrl()}/reset-password?token=${encodeURIComponent(token)}`;

    // Deliberately not awaited. A mail failure happens only when the account
    // exists, so surfacing it would re-create the enumeration oracle this
    // method exists to avoid — and awaiting a ~500ms send on that branch alone
    // makes the response time itself the oracle.
    void this.notificationService
      .sendEmail(
        user.email,
        'Reset your OpenForm password',
        `<p>Hi ${user.firstName},</p>
         <p>Use the link below to choose a new password. It expires in ${this.config.getPasswordResetTtlMinutes()} minutes and can only be used once.</p>
         <p><a href="${link}">Reset your password</a></p>
         <p>If you didn't ask for this, you can ignore this email — your password stays as it is.</p>`,
      )
      .catch((error: unknown) => {
        this.logger.error(
          `Password-reset email to user ${user.id} failed`,
          error instanceof Error ? error.stack : String(error),
        );
      });
  }
}
