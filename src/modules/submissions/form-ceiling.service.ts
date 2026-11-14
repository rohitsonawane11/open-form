import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';

interface CeilingWindow {
  count: number;
  resetAt: number;
}

/** Above this many tracked forms, expired windows are swept on the next write. */
const SWEEP_THRESHOLD = 1000;
const WINDOW_MS = 60_000;

/**
 * PRD §8: "plus configurable form-wide abuse ceiling".
 *
 * A fixed window per form across ALL IPs. This is the control that catches a
 * distributed flood, which per-IP limiting misses by definition — a thousand
 * addresses sending nine submissions each never trips a ten-per-IP limit.
 *
 * In-memory, which PRD §8 explicitly permits for a single instance: "A single
 * API instance may use an in-memory limiter; shared limiting is required
 * before horizontal scaling." With N instances each enforces its own ceiling,
 * so the effective limit is N× the configured one.
 */
@Injectable()
export class FormCeilingService {
  private readonly logger = new Logger(FormCeilingService.name);
  private readonly windows = new Map<string, CeilingWindow>();
  private readonly limit: number;

  constructor(config: AppConfigService) {
    this.limit = config.getFormSubmissionCeiling();
  }

  /** False when this form is over its ceiling for the current minute. */
  consume(formId: string): boolean {
    const now = Date.now();
    const window = this.windows.get(formId);

    if (!window || window.resetAt <= now) {
      this.windows.set(formId, { count: 1, resetAt: now + WINDOW_MS });
      this.sweep(now);
      return true;
    }

    window.count += 1;

    if (window.count > this.limit) {
      // Once per window, not once per request — otherwise the flood becomes a
      // log flood as well.
      if (window.count === this.limit + 1) {
        this.logger.warn(
          `form.ceiling.exceeded: form ${formId} passed ${this.limit} submissions in a minute`,
        );
      }
      return false;
    }

    return true;
  }

  /**
   * Drops expired windows. Not incidental: a map keyed by form id would
   * otherwise grow forever, and an attacker can drive that growth by
   * submitting to many forms.
   */
  private sweep(now: number): void {
    if (this.windows.size < SWEEP_THRESHOLD) return;

    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}
