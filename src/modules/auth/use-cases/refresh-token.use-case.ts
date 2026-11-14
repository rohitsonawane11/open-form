import { Injectable, UnauthorizedException } from '@nestjs/common';

import { SessionsService } from '../sessions.service';
import { AuthService } from '../auth.service';
import { UsersService } from '../../users/users.service';
import { UserStatus } from '../../users/entities/user.entity';

@Injectable()
export class RefreshTokenUseCase {
  constructor(
    private sessionsService: SessionsService,
    private usersService: UsersService,
    private authService: AuthService,
  ) {}

  /**
   * Trades a valid refresh cookie for a fresh access token.
   *
   * Every failure — no cookie, unknown token, revoked, expired, suspended
   * account — gives the same message. Telling them apart would tell someone
   * guessing which half of the guess was right.
   */
  async execute(refreshToken: string | undefined): Promise<{
    access_token: string;
  }> {
    const expired = () =>
      new UnauthorizedException('Session expired. Please sign in again.');

    if (refreshToken === undefined || refreshToken === '') {
      throw expired();
    }

    const session = await this.sessionsService.findActive(refreshToken);

    if (session === null) {
      throw expired();
    }

    // Re-checked here, not just at login: this is what makes suspending an
    // account take effect at its next refresh.
    const user = await this.usersService
      .findOne(session.userId)
      .catch(() => null);

    if (user === null || user.status !== UserStatus.ACTIVE) {
      throw expired();
    }

    // The cookie is deliberately untouched — same session, same expiry. A
    // rotating design would issue a new one here.
    return this.authService.signAccessToken(user);
  }
}
