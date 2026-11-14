import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';

import { AppConfigService } from '../../../config/app-config.service';
import type { AuthUser } from '../../../common/interfaces/auth-user.interface';
import { UsersService } from '../../users/users.service';
import { UserStatus } from '../../users/entities/user.entity';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: AppConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getJwtAccessSecret(),
    });
  }

  /**
   * PRD §4: "Validate user/session active state on authenticated requests."
   *
   * The payload alone is not enough — it was minted up to an access-token TTL
   * ago. Re-reading the user means suspending an account takes effect on the
   * next request, and `emailVerified` reflects the database rather than
   * whatever was true when the token was signed.
   */
  async validate(payload: { sub: string }): Promise<AuthUser> {
    // A token for a user who no longer exists is an authentication failure,
    // not a 404 — so findOne's NotFoundError becomes a 401 here.
    const user = await this.usersService.findOne(payload.sub).catch(() => null);

    if (user === null || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException();
    }

    return {
      sub: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      emailVerified: user.isEmailVerified,
    };
  }
}
