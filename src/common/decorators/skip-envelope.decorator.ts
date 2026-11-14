import { SetMetadata } from '@nestjs/common';

/**
 * Opts a handler out of the global {success, message, meta, data} envelope
 * applied by ResponseInterceptor.
 *
 * For responses that are not part of the product API and whose shape is fixed
 * by something else — health probes read by an orchestrator, file downloads —
 * the envelope is wrong rather than merely redundant: it would report
 * `success: true` on a 503 readiness failure.
 */
export const SKIP_ENVELOPE_KEY = 'skipEnvelope';
export const SkipEnvelope = () => SetMetadata(SKIP_ENVELOPE_KEY, true);
