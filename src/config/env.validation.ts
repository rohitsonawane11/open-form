import * as Joi from 'joi';

/**
 * Every environment variable the application reads, in one place.
 *
 * ConfigModule applies this at startup with `convert: true`, so values arrive
 * already coerced — `TRUST_PROXY` is a real boolean here, not the string
 * "false", which is truthy and the reason that bug is so common.
 *
 * Anything `.required()` has no safe default and must fail fast. Anything with
 * a default is safe for local development as shipped.
 */
export const envValidationSchema = Joi.object({
  // --- Runtime ---------------------------------------------------------
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace')
    .default('debug'),

  /** Public base URL of this API — verification links, OAuth callbacks. */
  APP_URL: Joi.string().uri().default('http://localhost:3000'),

  /**
   * The single allowed browser origin (PRD §14: restrictive CORS).
   * 3100 because the API holds 3000 — see docs/frontend-spec.md.
   */
  FRONTEND_URL: Joi.string().uri().default('http://localhost:3100'),

  /**
   * PRD §8. Enable ONLY behind a trusted reverse proxy: otherwise a client
   * spoofs X-Forwarded-For and evades the per-IP submission limit entirely.
   */
  TRUST_PROXY: Joi.boolean().default(false),

  // --- Database --------------------------------------------------------
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  DB_LOGGING: Joi.boolean().default(false),

  // --- Auth: tokens ----------------------------------------------------
  /**
   * Two DISTINCT secrets. Share one and a refresh token is accepted as an
   * access token, which defeats the whole point of short access tokens.
   *
   * Generate with:
   *   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   */
  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_SECRET: Joi.string()
    .min(32)
    .required()
    .disallow(Joi.ref('JWT_ACCESS_SECRET'))
    .messages({
      'any.invalid':
        'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET, or a refresh token would be accepted as an access token.',
    }),

  /**
   * PRD §4: access 15 minutes. A `ms` duration string — the pattern is
   * enforced here so `JWT_ACCESS_TTL=fifteen` fails at boot rather than
   * producing a token that never expires.
   */
  JWT_ACCESS_TTL: Joi.string()
    .pattern(/^\d+(ms|s|m|h|d|w|y)$/)
    .default('15m')
    .messages({
      'string.pattern.base':
        'JWT_ACCESS_TTL must be a duration like "15m", "1h" or "7d".',
    }),
  REFRESH_TTL_DAYS: Joi.number().integer().min(1).default(30),

  /** PRD §4: verification 24 hours, password reset 30 minutes. */
  VERIFICATION_TTL_HOURS: Joi.number().integer().min(1).default(24),
  PASSWORD_RESET_TTL_MINUTES: Joi.number().integer().min(1).default(30),

  // --- Auth: cookies ---------------------------------------------------
  COOKIE_DOMAIN: Joi.string().allow('').default(''),
  /** PRD §4: Secure, HttpOnly refresh cookie in production. */
  COOKIE_SECURE: Joi.boolean().default(false),
  COOKIE_SAME_SITE: Joi.string().valid('lax', 'strict', 'none').default('lax'),

  // --- Auth: Argon2id --------------------------------------------------
  /**
   * PRD §4: "configure cost for deployment capacity". Defaults are the OWASP
   * second recommended profile: 19 MiB, 2 iterations, 1 lane.
   */
  ARGON2_MEMORY_COST: Joi.number().integer().min(8192).default(19456),
  ARGON2_TIME_COST: Joi.number().integer().min(2).default(2),
  ARGON2_PARALLELISM: Joi.number().integer().min(1).default(1),

  // --- Google OAuth ----------------------------------------------------
  /** Optional, so the app boots without Google configured (doc 13). */
  GOOGLE_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_CLIENT_SECRET: Joi.string().allow('').default(''),
  GOOGLE_CALLBACK_URL: Joi.string()
    .uri()
    .default('http://localhost:3000/api/v1/auth/google/callback'),

  // --- Mail ------------------------------------------------------------
  /**
   * 'console' prints the email instead of sending it. PRD §4 requires a send
   * failure to preserve the account, so local development must never depend
   * on a reachable SMTP server.
   */
  MAIL_TRANSPORT: Joi.string().valid('console', 'smtp').default('console'),
  MAIL_FROM: Joi.string().default('OpenForms <no-reply@openforms.local>'),
  // SMTP_HOST: Joi.string().allow('').default(''),
  // SMTP_PORT: Joi.number().port().default(1025),
  // SMTP_SECURE: Joi.boolean().default(false),
  // SMTP_USER: Joi.string().allow('').default(''),
  // SMTP_PASSWORD: Joi.string().allow('').default(''),
  RESEND_API_KEY: Joi.string().min(3),
  // --- Abuse controls (PRD §8) -----------------------------------------
  THROTTLE_TTL_SECONDS: Joi.number().integer().min(1).default(60),
  THROTTLE_LIMIT: Joi.number().integer().min(1).default(100),
  /** Ten submissions per minute per IP per form. */
  SUBMISSION_THROTTLE_LIMIT: Joi.number().integer().min(1).default(10),
  /** Form-wide ceiling per minute, across all IPs. */
  FORM_SUBMISSION_CEILING: Joi.number().integer().min(1).default(300),

  // --- Limits (PRD §6, §9) ---------------------------------------------
  MAX_BODY_BYTES: Joi.number().integer().min(1024).default(262144),
  CSV_EXPORT_MAX_ROWS: Joi.number().integer().min(1).default(10000),
});
