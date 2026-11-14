import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule, seconds } from '@nestjs/throttler';
import type { ExecutionContext } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { AppConfigService } from '../../config/app-config.service';

interface ThrottledRequest {
  path?: string;
  url?: string;
  method?: string;
  ip?: string;
  params?: Record<string, string>;
}

const requestOf = (context: ExecutionContext): ThrottledRequest =>
  context.switchToHttp().getRequest<ThrottledRequest>();

const pathOf = (context: ExecutionContext): string => {
  const request = requestOf(context);
  return request.path ?? request.url ?? '';
};

/** Probes fire every few seconds; a throttled readiness check would take the instance out of rotation. */
const isHealth = (context: ExecutionContext): boolean =>
  pathOf(context).startsWith('/health');

/** POST /api/v1/auth/login — PRD §4's credential-stuffing surface. */
const isLogin = (context: ExecutionContext): boolean =>
  requestOf(context).method === 'POST' &&
  pathOf(context).endsWith('/auth/login');

/**
 * POST /api/v1/auth/forgot-password — sends an email to any address the caller
 * names, so an unthrottled one is a spam amplifier.
 */
const isForgotPassword = (context: ExecutionContext): boolean =>
  requestOf(context).method === 'POST' &&
  pathOf(context).endsWith('/auth/forgot-password');

/**
 * POST /api/v1/auth/reset-password — public and accepts a secret. The token is
 * 256 bits so it is not guessable, but the limit caps a script replaying
 * stolen or scraped links.
 */
const isResetPassword = (context: ExecutionContext): boolean =>
  requestOf(context).method === 'POST' &&
  pathOf(context).endsWith('/auth/reset-password');

/**
 * POST /api/v1/auth/resend-verification — authenticated, but it still sends an
 * email on demand, which is the part worth bounding.
 */
const isResendVerification = (context: ExecutionContext): boolean =>
  requestOf(context).method === 'POST' &&
  pathOf(context).endsWith('/auth/resend-verification');

/** POST /api/v1/public/forms/:slug/submissions — PRD §8. */
const isPublicSubmission = (context: ExecutionContext): boolean =>
  requestOf(context).method === 'POST' &&
  /\/public\/forms\/[^/]+\/submissions$/.test(pathOf(context));

/**
 * PRD §8 and §4 abuse controls.
 *
 * Three named throttlers, each scoped by its own `skipIf`. The scoping is
 * load-bearing: @nestjs/throttler evaluates EVERY configured throttler against
 * every request, so an unscoped `auth` throttler of 10/minute would silently
 * cap the whole API at 10 requests a minute.
 *
 * The per-throttler `getTracker` also removes the need for a ThrottlerGuard
 * subclass — the submission limit gets its own key without a second guard
 * double-counting the same request.
 *
 * All of this is per-process and in-memory, which PRD §8 explicitly allows for
 * one instance: "A single API instance may use an in-memory limiter; shared
 * limiting is required before horizontal scaling." With N instances the
 * effective limits become N×. Moving to Redis storage is the documented step
 * before scaling out.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        // The default surfaces as "ThrottlerException: Too Many Requests",
        // which names an internal class to the caller and reads like a crash.
        errorMessage: 'Too many requests. Please slow down and try again.',
        throttlers: [
          {
            // Baseline for everything else, keyed on IP.
            name: 'default',
            ttl: seconds(config.getThrottleTtlSeconds()),
            limit: config.getThrottleLimit(),
            skipIf: (context) =>
              isHealth(context) ||
              // Skipped here because each has a tighter, differently-keyed
              // limit below; counting them twice would make the stricter
              // limit unreachable or the looser one meaningless.
              isLogin(context) ||
              isForgotPassword(context) ||
              isResetPassword(context) ||
              isResendVerification(context) ||
              isPublicSubmission(context),
          },
          {
            // PRD §4: "Login failures use a generic message and rate limiting."
            name: 'auth',
            ttl: seconds(60),
            limit: 10,
            skipIf: (context) => !isLogin(context),
          },
          {
            // Five reset emails an hour per IP is generous for a human who
            // mistypes their address and stingy for a script pointing this at
            // someone else's inbox.
            name: 'forgotPassword',
            ttl: seconds(3600),
            limit: 5,
            skipIf: (context) => !isForgotPassword(context),
          },
          {
            // Ten an hour: a human retries a failed reset a handful of times,
            // a replay script does not.
            name: 'resetPassword',
            ttl: seconds(3600),
            limit: 10,
            skipIf: (context) => !isResetPassword(context),
          },
          {
            // Five an hour: a user who never got the first mail tries again a
            // couple of times, not fifty.
            name: 'resendVerification',
            ttl: seconds(3600),
            limit: 5,
            skipIf: (context) => !isResendVerification(context),
          },
          {
            // PRD §8: "ten submissions/minute/IP/form".
            name: 'submission',
            ttl: seconds(60),
            limit: config.getSubmissionThrottleLimit(),
            skipIf: (context) => !isPublicSubmission(context),
            getTracker: (req: Record<string, unknown>) => {
              const request = req as ThrottledRequest;
              // IP *and* form. Keying on IP alone would let a flood against
              // one form lock out every other form's respondents behind the
              // same NAT; keying on the form alone would let one script
              // exhaust the budget for everyone.
              //
              // req.ip is only the real client when Express trusts the proxy —
              // main.ts sets that from TRUST_PROXY (PRD §8).
              const ip = request.ip ?? 'unknown';
              const slug = request.params?.slug ?? 'unknown';

              // Hashed so raw IP addresses are not retained as limiter keys.
              return createHash('sha256').update(`${ip}:${slug}`).digest('hex');
            },
          },
        ],
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class ThrottlingModule {}
