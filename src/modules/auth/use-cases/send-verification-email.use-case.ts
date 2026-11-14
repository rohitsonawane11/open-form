import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';

import { AuthToken, AuthTokenPurpose } from '../entities/auth-token.entity';
import { TokenHelper } from '../../../common';
import { AppConfigService } from '../../../config/app-config.service';
import { User } from '../../users/entities/user.entity';
import NotificationService from '../../notification/notification.service';

/**
 * Shared by registration and resend-verification.
 *
 * The two halves are exposed separately because they belong at different
 * moments: PRD §4 requires the token row to be written in the same transaction
 * as the user, with the email sent only after that commits.
 */
@Injectable()
export class SendVerificationEmailUseCase {
  private readonly logger = new Logger(SendVerificationEmailUseCase.name);

  constructor(
    private dataSource: DataSource,
    private notificationService: NotificationService,
    private config: AppConfigService,
  ) {}

  /** Mints a token inside the caller's transaction and returns the raw value. */
  async issue(userId: string, manager: EntityManager): Promise<string> {
    const { token, hash } = TokenHelper.generate();
    const expiresAt = new Date(
      Date.now() + this.config.getVerificationTtlHours() * 60 * 60 * 1000,
    );

    // One live link at a time, as with password reset: requesting a new one
    // retires the previous, so an older email that leaks later is worthless.
    await manager.update(
      AuthToken,
      {
        userId,
        purpose: AuthTokenPurpose.EMAIL_VERIFICATION,
        consumedAt: IsNull(),
      },
      { consumedAt: new Date() },
    );

    await manager.save(
      manager.create(AuthToken, {
        userId,
        purpose: AuthTokenPurpose.EMAIL_VERIFICATION,
        tokenHash: hash,
        expiresAt,
        consumedAt: null,
      }),
    );

    return token;
  }

  /**
   * Logged and swallowed, never rethrown: a mail outage must not fail the
   * registration that triggered it. Resend-verification is the recovery path.
   */
  async send(user: User, token: string): Promise<void> {
    const link = `${this.config.getFrontendUrl()}/verify-email?token=${encodeURIComponent(token)}`;

    try {
      await this.notificationService.sendEmail(
        user.email,
        'Verify your OpenForm email',
        `<p>Hi ${user.firstName},</p>
         <p>Welcome to OpenForm. Confirm this address to finish setting up your account — the link expires in ${this.config.getVerificationTtlHours()} hours.</p>
         <p><a href="${link}">Verify your email</a></p>`,
      );
    } catch (error: unknown) {
      this.logger.error(
        `Verification email to user ${user.id} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Both halves, for callers that are not already in a transaction. */
  async execute(user: User): Promise<void> {
    const token = await this.dataSource.transaction((manager) =>
      this.issue(user.id, manager),
    );

    // The id only — the link is a live credential until consumed.
    this.logger.log(`Verification email issued for user ${user.id}`);

    await this.send(user, token);
  }
}
