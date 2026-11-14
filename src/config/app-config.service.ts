import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type NodeEnv = 'development' | 'production' | 'test';
/** A `ms`-style duration, e.g. '15m'. Matches the pattern in envValidationSchema. */
export type DurationString =
  `${number}${'ms' | 's' | 'm' | 'h' | 'd' | 'w' | 'y'}`;
export type SameSite = 'lax' | 'strict' | 'none';
export type MailTransport = 'console' | 'smtp';

export interface CookieOptions {
  domain?: string;
  secure: boolean;
  sameSite: SameSite;
}

export interface Argon2Options {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

export interface GoogleOAuthOptions {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  /** Doc 13 registers the Google strategy only when both halves are present. */
  enabled: boolean;
}

export interface MailOptions {
  transport: MailTransport;
  from: string;

  // smtp: {
  //   host: string;
  //   port: number;
  //   secure: boolean;
  //   user: string;
  //   password: string;
  // };
}

/**
 * The one typed way to read configuration.
 *
 * Nothing outside this class calls `ConfigService.get()` or touches
 * `process.env`, for three reasons:
 *
 *   - a typo in a key name becomes a compile error instead of `undefined`
 *     silently flowing into a JWT signature or a database host;
 *   - the type is declared once here rather than guessed at each call site;
 *   - a required value that is somehow missing fails loudly at the moment it
 *     is read, naming the variable, instead of surfacing later as a confusing
 *     downstream error.
 *
 * Values arrive already validated and coerced by `envValidationSchema`, so the
 * getters below do no parsing of their own.
 */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService) {}

  // --- Runtime ---------------------------------------------------------

  getNodeEnv(): NodeEnv {
    return this.require<NodeEnv>('NODE_ENV');
  }

  isProduction(): boolean {
    return this.getNodeEnv() === 'production';
  }

  getPort(): number {
    return this.require<number>('PORT');
  }

  getLogLevel(): string {
    return this.require<string>('LOG_LEVEL');
  }

  /** Public base URL of this API — verification links, OAuth callbacks. */
  getAppUrl(): string {
    return this.require<string>('APP_URL');
  }

  /** The single browser origin CORS allows (PRD §14). */
  getFrontendUrl(): string {
    return this.require<string>('FRONTEND_URL');
  }

  getTrustProxy(): boolean {
    return this.require<boolean>('TRUST_PROXY');
  }

  // --- Database --------------------------------------------------------

  getDbHost(): string {
    return this.require<string>('DB_HOST');
  }

  getDbPort(): number {
    return this.require<number>('DB_PORT');
  }

  getDbUsername(): string {
    return this.require<string>('DB_USERNAME');
  }

  getDbPassword(): string {
    return this.require<string>('DB_PASSWORD');
  }

  getDbName(): string {
    return this.require<string>('DB_NAME');
  }

  getDbLogging(): boolean {
    return this.require<boolean>('DB_LOGGING');
  }

  // --- Auth: tokens ----------------------------------------------------

  /** PRD §4. Distinct from the refresh secret — the schema enforces it. */
  getJwtAccessSecret(): string {
    return this.require<string>('JWT_ACCESS_SECRET');
  }

  getJwtRefreshSecret(): string {
    return this.require<string>('JWT_REFRESH_SECRET');
  }

  /**
   * PRD §4: 15 minutes.
   *
   * Typed as the `ms` duration template rather than plain `string` so it drops
   * straight into JwtSignOptions.expiresIn. The schema enforces the same
   * pattern at boot, so the assertion cannot be wrong at runtime.
   */
  getJwtAccessTtl(): DurationString {
    return this.require<string>('JWT_ACCESS_TTL') as DurationString;
  }

  /** PRD §4: refresh session lifetime, 30 days. */
  getRefreshTtlDays(): number {
    return this.require<number>('REFRESH_TTL_DAYS');
  }

  /** PRD §4: email verification token, 24 hours. */
  getVerificationTtlHours(): number {
    return this.require<number>('VERIFICATION_TTL_HOURS');
  }

  /** PRD §4: password reset token, 30 minutes. */
  getPasswordResetTtlMinutes(): number {
    return this.require<number>('PASSWORD_RESET_TTL_MINUTES');
  }

  // --- Auth: cookies ---------------------------------------------------

  /** PRD §4: Secure, HttpOnly refresh cookie in production. */
  getCookieOptions(): CookieOptions {
    const domain = this.require<string>('COOKIE_DOMAIN');

    return {
      // An empty string would scope the cookie to the literal host "", so it
      // becomes undefined — "use the request host" — instead.
      domain: domain === '' ? undefined : domain,
      secure: this.require<boolean>('COOKIE_SECURE'),
      sameSite: this.require<SameSite>('COOKIE_SAME_SITE'),
    };
  }

  // --- Auth: password hashing ------------------------------------------

  /** PRD §4: "configure cost for deployment capacity." */
  getArgon2Options(): Argon2Options {
    return {
      memoryCost: this.require<number>('ARGON2_MEMORY_COST'),
      timeCost: this.require<number>('ARGON2_TIME_COST'),
      parallelism: this.require<number>('ARGON2_PARALLELISM'),
    };
  }

  // --- Google OAuth ----------------------------------------------------

  getGoogleOAuth(): GoogleOAuthOptions {
    const clientId = this.require<string>('GOOGLE_CLIENT_ID');
    const clientSecret = this.require<string>('GOOGLE_CLIENT_SECRET');

    return {
      clientId,
      clientSecret,
      callbackUrl: this.require<string>('GOOGLE_CALLBACK_URL'),
      // Both halves, not either: a client id without a secret produces a
      // strategy that fails at the callback rather than at startup.
      enabled: clientId !== '' && clientSecret !== '',
    };
  }

  // --- Mail ------------------------------------------------------------

  getResendApiKey() {
    return this.require<string>('RESEND_API_KEY');
  }
  getMail(): MailOptions {
    return {
      transport: this.require<MailTransport>('MAIL_TRANSPORT'),
      from: this.require<string>('MAIL_FROM'),

      // smtp: {
      //   host: this.require<string>('SMTP_HOST'),
      //   port: this.require<number>('SMTP_PORT'),
      //   secure: this.require<boolean>('SMTP_SECURE'),
      //   user: this.require<string>('SMTP_USER'),
      //   password: this.require<string>('SMTP_PASSWORD'),
      // },
    };
  }

  // --- Abuse controls (PRD §8) -----------------------------------------

  getThrottleTtlSeconds(): number {
    return this.require<number>('THROTTLE_TTL_SECONDS');
  }

  getThrottleLimit(): number {
    return this.require<number>('THROTTLE_LIMIT');
  }

  /** PRD §8: ten submissions per minute, per IP, per form. */
  getSubmissionThrottleLimit(): number {
    return this.require<number>('SUBMISSION_THROTTLE_LIMIT');
  }

  /** PRD §8: form-wide ceiling per minute, across all IPs. */
  getFormSubmissionCeiling(): number {
    return this.require<number>('FORM_SUBMISSION_CEILING');
  }

  // --- Limits ----------------------------------------------------------

  /** PRD §6: 256 KiB. */
  getMaxBodyBytes(): number {
    return this.require<number>('MAX_BODY_BYTES');
  }

  /** PRD §9: 10,000. */
  getCsvExportMaxRows(): number {
    return this.require<number>('CSV_EXPORT_MAX_ROWS');
  }

  /**
   * Every getter goes through here.
   *
   * `envValidationSchema` already guarantees these exist, so a miss means the
   * schema and this class have drifted apart — a programming error worth
   * crashing on, not a `?? fallback` that hides it. A silent default is how a
   * JWT ends up signed with `undefined`.
   */
  private require<T>(key: string): T {
    const value = this.config.get<T>(key);

    if (value === undefined || value === null) {
      throw new Error(
        `Configuration key "${key}" is not set. It is missing from envValidationSchema, or ConfigModule was not initialised.`,
      );
    }

    return value;
  }
}
