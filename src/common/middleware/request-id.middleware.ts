// src/common/middleware/metrics.middleware.ts
import type { NextFunction, Request, Response } from 'express';
import type { PrometheusService } from '../../modules/prometheus/prometheus.service';

/**
 * Paths that must never be counted.
 *
 * - /health/* is polled by an orchestrator every few seconds forever. Counting
 *   it makes the request-rate graph a flat line of probe traffic with the real
 *   traffic as noise on top, and it inflates the denominator of every error
 *   ratio so a genuine failure rate looks smaller than it is.
 * - /api/v1/metrics is Prometheus scraping. Counting the scrape means the act
 *   of observing changes the measurement, and an idle service reports a
 *   permanent baseline request rate equal to 1/scrape_interval.
 *
 * Same exclusions as the pino `autoLogging.ignore` in app.module.ts, for the
 * same reason.
 */
const EXCLUDED_PREFIXES = ['/health', '/api/v1/metrics'];

/**
 * A factory, not a plain function, because the middleware needs the singleton
 * PrometheusService and middleware registered via app.use() gets no DI. main.ts
 * resolves the service out of the container and closes over it — the same thing
 * it already does for the pino Logger via app.get(Logger).
 */
export const metricsMiddleware =
  (metrics: PrometheusService) =>
  (req: Request, res: Response, next: NextFunction): void => {
    if (EXCLUDED_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
      return next();
    }

    // Monotonic, nanosecond-resolution, and immune to the wall clock being
    // adjusted mid-request. Date.now() arithmetic can go negative across an NTP
    // step, which lands in the +Inf bucket and never leaves.
    const startedAt = process.hrtime.bigint();

    // Labelled before the route is known, so the in-flight gauge uses a
    // placeholder. It is a gauge with a short lifetime; precision matters less
    // than the inc/dec staying balanced.
    const inFlightLabels = { method: req.method, route: 'in_flight' };
    metrics.httpRequestsInFlight.inc(inFlightLabels);

    // 'finish' fires once the last byte is handed to the kernel. Use 'close'
    // as well, because a client that disconnects mid-response fires 'close'
    // without 'finish' — and without this the in-flight gauge leaks upward
    // forever, one unit per abandoned request, until the process restarts.
    let recorded = false;
    const record = (): void => {
      if (recorded) return;
      recorded = true;

      metrics.httpRequestsInFlight.dec(inFlightLabels);

      const labels = {
        method: req.method,
        route: resolveRoute(req),
        status_code: String(res.statusCode),
      };

      metrics.httpRequestsTotal.inc(labels);

      // Seconds, as a float. Chapter 03 §6: base units, never milliseconds.
      const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      metrics.httpRequestDuration.observe(labels, durationSeconds);
    };

    res.on('finish', record);
    res.on('close', record);

    next();
  };

/**
 * The route PATTERN, never the resolved path.
 *
 * `req.route` is populated by Express only once a route has matched, which has
 * not happened when this middleware runs — but it HAS happened by the time
 * 'finish' fires, which is the only reason this works. Reading req.route at
 * middleware entry would give you undefined every time.
 *
 * Chapter 01 §4 is the whole argument for this function: `/api/v1/forms/:formId`
 * is one series, `/api/v1/forms/<uuid>` is one series per form ever created.
 */
function resolveRoute(req: Request): string {
  const path: unknown = req.route?.path;

  // Express 5 allows a route to be registered with an array of paths or a
  // regex. Nest does not do this today, but a stray value here becomes a label,
  // so coerce rather than trust.
  const pattern =
    typeof path === 'string'
      ? path
      : Array.isArray(path)
        ? path.join('|')
        : undefined;

  if (!pattern) {
    // No match: a 404, or a request rejected before routing. One fixed label
    // value, so 404 scans from a bot cannot create series. This bucket is also
    // worth a panel of its own — a spike in it is someone probing you.
    return 'unmatched';
  }

  // Nest mounts routes on a sub-router when a global prefix is set, so
  // req.route.path may be the path WITHOUT the /api/v1 prefix while req.baseUrl
  // holds the prefix. Joining them yields the full pattern. Verify step 3
  // tells you which form your version produces — if the labels already start
  // with /api/v1, drop the baseUrl concatenation.
  return `${req.baseUrl ?? ''}${pattern}` || pattern;
}
