import { Injectable, Logger } from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { PasswordHelper } from '../../common';
import { JwtService } from '@nestjs/jwt';
import { User } from '../users/entities/user.entity';
import { SessionsService } from './sessions.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private sessionsService: SessionsService,
  ) {}

  async validateUser(email: string, password: string): Promise<User | null> {
    this.logger.log(`user is logging with email ${email}`);
    const user = await this.usersService.findByEmailWithPassword(email);

    // Null for a Google-only account too: there is no password to compare,
    // and "invalid credentials" is the right answer either way.
    if (user === null || user.password === null) {
      return null;
    }

    const isMatched = await PasswordHelper.comparePassword(
      password,
      user.password,
    );

    return isMatched ? user : null;
  }

  /**
   * Opens a session and returns both tokens.
   *
   * The caller puts `refreshToken` in an HttpOnly cookie and returns ONLY
   * `access_token` in the body — putting the refresh token in a response body
   * would undo the point of the cookie.
   */
  async login(
    user: User,
    userAgent?: string,
  ): Promise<{ access_token: string; refreshToken: string }> {
    const refreshToken = await this.sessionsService.issue(user, userAgent);

    return { ...(await this.signAccessToken(user)), refreshToken };
  }

  /** `sub` only — JwtStrategy reads nothing else and loads the rest. */
  async signAccessToken(user: User): Promise<{ access_token: string }> {
    return {
      access_token: await this.jwtService.signAsync({ sub: user.id }),
    };
  }
}
