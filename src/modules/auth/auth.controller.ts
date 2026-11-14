import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import type { AuthUser } from '../../common';
import { CurrentUser, Public } from '../../common';
import { LocalAuthGuard } from './guards/local.guard';
import { AuthService } from './auth.service';
import { RegisterUserUseCase } from './use-cases/register-user.use-case';
import { RegisterUserUseCaseDto } from './dto/register-user.use-case.dto';
import { ChangePasswordUseCase } from './use-cases/change-password.use-case';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordUseCase } from './use-cases/forgot-password.use-case';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordUseCase } from './use-cases/reset-password.use-case';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailUseCase } from './use-cases/verify-email.use-case';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendVerificationUseCase } from './use-cases/resend-verification.use-case';
import { RefreshTokenUseCase } from './use-cases/refresh-token.use-case';
import { SessionsService } from './sessions.service';
import {
  REFRESH_COOKIE_NAME,
  clearRefreshCookie,
  setRefreshCookie,
} from './cookie.helper';
import { AppConfigService } from '../../config/app-config.service';
import type { User } from '../users/entities/user.entity';

/**
 * Route surface only — every body is a stub.
 *
 * The decorators here are the contract: path, method, status code and whether
 * the route is public. Guards, DTOs and service calls get wired in as each
 * flow is built.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private readonly registerUseCase: RegisterUserUseCase,
    private readonly changePasswordUseCase: ChangePasswordUseCase,
    private readonly forgotPasswordUseCase: ForgotPasswordUseCase,
    private readonly resetPasswordUseCase: ResetPasswordUseCase,
    private readonly verifyEmailUseCase: VerifyEmailUseCase,
    private readonly resendVerificationUseCase: ResendVerificationUseCase,
    private readonly refreshTokenUseCase: RefreshTokenUseCase,
    private readonly sessionsService: SessionsService,
    private readonly config: AppConfigService,
  ) {}

  /** Typed once here rather than at each handler that needs the cookie. */
  private refreshCookieOf(req: Request): string | undefined {
    return req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
  }

  @Post('register')
  @Public()
  register(@Body() dto: RegisterUserUseCaseDto) {
    return this.registerUseCase.execute(dto);
  }

  /**
   * LocalAuthGuard has already checked the password and put the user on the
   * request, so there is nothing to validate here.
   *
   * `passthrough: true` lets us set a cookie while the response envelope still
   * applies to the returned body.
   */
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  async login(
    @Req() req: Request & { user: User },
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ access_token: string }> {
    const { access_token, refreshToken } = await this.authService.login(
      req.user,
      req.headers['user-agent'],
    );

    setRefreshCookie(res, refreshToken, this.config);

    // Only the access token. The refresh token goes in the HttpOnly cookie
    // and must never appear in a body, or the cookie buys nothing.
    return { access_token };
  }

  /**
   * The refresh cookie is the credential, so this stays public — the access
   * token is expected to be expired by the time anyone calls this.
   */
  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  refresh(@Req() req: Request): Promise<{ access_token: string }> {
    return this.refreshTokenUseCase.execute(this.refreshCookieOf(req));
  }

  /**
   * Public for the same reason as refresh: logging out with an already-expired
   * access token must still end the session, and the cookie identifies it.
   */
  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const refreshToken = this.refreshCookieOf(req);

    if (refreshToken !== undefined) {
      await this.sessionsService.revoke(refreshToken);
    }

    // Cleared even when there was no session to revoke — the caller asked to
    // be logged out, so leaving a stale cookie behind would be wrong.
    clearRefreshCookie(res, this.config);
  }

  /**
   * The authenticated user behind the access token.
   *
   * Returns the identity JwtStrategy already resolved — no second query. The
   * full profile (email, status, createdAt) lives at GET /users/me; this is
   * the "who am I / is my token still good" check, which is why it is cheap.
   */
  @Get('me')
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }

  // --- email verification ----------------------------------------------

  /** The emailed token is the credential, so this stays public. */
  @Post('verify-email')
  @Public()
  @HttpCode(HttpStatus.OK)
  verifyEmail(@Body() dto: VerifyEmailDto): Promise<void> {
    return this.verifyEmailUseCase.execute(dto);
  }

  /**
   * Authenticated, unlike its neighbours: PRD §4 lets unverified users sign
   * in, so they can always reach this. Taking the user from the token rather
   * than an email in the body keeps it off the enumeration surface.
   */
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  resendVerification(@CurrentUser('sub') userId: string): Promise<void> {
    return this.resendVerificationUseCase.execute(userId);
  }

  // --- password recovery -----------------------------------------------

  /**
   * Changing a known password, as opposed to resetting a forgotten one: the
   * current password is the proof, so this route is authenticated and the
   * global JwtAuthGuard covers it — no @Public() here, unlike its neighbours.
   */
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentUser('sub') userId: string,
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    return this.changePasswordUseCase.execute(userId, dto);
  }

  /**
   * PRD §4: responds neutrally. The 200 here means "request received", never
   * "that account exists" — see ForgotPasswordUseCase for why every branch
   * has to look identical from out here.
   */
  @Post('forgot-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  forgotPassword(@Body() dto: ForgotPasswordDto): Promise<void> {
    return this.forgotPasswordUseCase.execute(dto);
  }

  /**
   * The emailed token is the credential, which is why this is public and takes
   * no current password. Every token failure — unknown, expired, already used
   * — answers identically; see ResetPasswordUseCase.
   */
  @Post('reset-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    return this.resetPasswordUseCase.execute(dto);
  }

  // --- google oauth ----------------------------------------------------

  /** Redirect to Google's consent screen. */
  @Get('google')
  @Public()
  googleAuth() {}

  /** Google's redirect target — sets the refresh cookie, then redirects. */
  @Get('google/callback')
  @Public()
  googleAuthCallback() {}
}
