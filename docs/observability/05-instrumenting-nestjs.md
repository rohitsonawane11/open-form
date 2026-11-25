# 05 — Instrumenting NestJS: the RED metrics

## Why

Your `/api/v1/metrics` endpoint serves 27 metrics and not one of them mentions HTTP. Prometheus
knows how much CPU the process has used and nothing about whether it is serving requests. This
chapter adds the three metrics from [chapter 01 §3](./01-why-observability.md) — rate, errors,
duration — for all 27 endpoints.

> The TypeScript here is yours to type, not paste. It is written against the real names and import
> paths in this repository, but it is not committed, so it has not been through `tsc`. If a type
> complains, the type is right and this document is out of date.

## 1. Fix the registry first

Two structural problems have to be dealt with before a single custom metric can work, and both are
invisible until you spend an hour wondering why a metric you definitely created is not in the
output.

**Problem one: the registry is private and is not the default one.**

```ts
// src/modules/prometheus/prometheus.service.ts — as it stands today
this.register = new client.Registry();
```

`prom-client` has a global default registry at `client.register`. Creating a metric with
`new Counter({ name, help, labelNames })` and no `registers` option puts it in *that* one. This
service renders a **different**, private registry. So the natural-looking thing — declare a counter
in some service, increment it — produces a metric that exists, increments correctly, and never
appears at `/api/v1/metrics`. There is no error. This is the single most common "my metric is
missing" cause, and chapter 14 lists it first.

**Problem two: the module exports nothing.**

```ts
// src/modules/prometheus/prometheus.module.ts — as it stands today
@Module({
  controllers: [PrometheusController],
  providers: [PrometheusService],
})
```

No `exports`, so no other module can inject `PrometheusService`. Nest will throw at startup the
moment something else asks for it.

Fix both at once. The service becomes the one place metrics are defined and the owner of the
registry:

```ts
// src/modules/prometheus/prometheus.service.ts
import { Injectable } from '@nestjs/common';
import * as client from 'prom-client';

@Injectable()
export class PrometheusService {
  /**
   * One registry for the whole process, owned here.
   *
   * Deliberately NOT prom-client's global `client.register`: a global is shared
   * with any library that also uses prom-client, and `collectDefaultMetrics`
   * against a global throws "already registered" if this provider is ever
   * instantiated twice — which the two .spec.ts files in this folder do, once
   * per test file.
   *
   * The consequence is that every metric in this app must pass
   * `registers: [this.registry]` explicitly. That is the trade-off: a little
   * ceremony in exchange for never fighting a global.
   */
  private readonly registry: client.Registry;

  // Public and readonly so collaborators increment them but cannot reassign
  // them. Defined here rather than scattered across feature modules so that
  // one file answers "what does this service expose", which is the question
  // you have during an incident.
  readonly httpRequestsTotal: client.Counter<'method' | 'route' | 'status_code'>;
  readonly httpRequestDuration: client.Histogram<'method' | 'route' | 'status_code'>;
  readonly httpRequestsInFlight: client.Gauge<'method'>;

  constructor() {
    this.registry = new client.Registry();

    // Stamped onto every sample in this registry. `job` and `instance` are
    // added by Prometheus at scrape time, so they are not repeated here.
    this.registry.setDefaultLabels({ app: 'open-form' });

    // The 27 process/runtime metrics. Chapter 07 covers which of them matter.
    client.collectDefaultMetrics({ register: this.registry });

    this.httpRequestsTotal = new client.Counter({
      name: 'http_requests_total',
      help: 'Total HTTP requests, by method, route pattern and status code.',
      // Every label here is bounded: ~5 methods, 27 route patterns, and the
      // handful of status codes this API actually returns. See §5.
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });

    this.httpRequestDuration = new client.Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds, by method, route pattern and status code.',
      labelNames: ['method', 'route', 'status_code'],
      // Buckets are permanent: stored data cannot be re-bucketed later, so
      // this is the one decision worth spending five minutes on. See §4.
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.httpRequestsInFlight = new client.Gauge({
      name: 'http_requests_in_flight',
      help: 'HTTP requests currently being served, by method.',
      // `method` only, and both omissions are deliberate:
      //   no status_code — the request has not finished, so it has none yet;
      //   no route — the request has not been ROUTED yet when this is
      //   incremented (§3 explains why), so there is nothing truthful to put
      //   there. A label you can only fill with a placeholder is a label that
      //   should not exist.
      labelNames: ['method'],
      registers: [this.registry],
    });
  }

  getMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  /**
   * The content type prom-client itself declares. Hand-writing
   * 'text/plain' works, but this carries the version and charset parameters
   * Prometheus expects, and it tracks the library if the format changes.
   */
  getContentType(): string {
    return this.registry.contentType;
  }
}
```

> **One registry per process, and what that means when there is more than one.** Two cases with
> different answers. *Multiple replicas* need nothing: Prometheus scrapes each one separately and
> tells them apart by the `instance` label it adds at scrape time, which is why the default labels
> above do not set it — chapter 13 §3 covers the HA side. *Node cluster mode* does need something:
> each worker gets its own process, therefore its own registry, so a scrape is answered by whichever
> worker the load balancer picked and reports that worker's view alone — a fraction of reality, and
> a different fraction each time. `prom-client`'s `AggregatorRegistry` exists for this, and
> collecting metrics in the primary process is the usual shape. Nothing in this series runs
> clustered, so it is a thing to recognise rather than build.

```ts
// src/modules/prometheus/prometheus.module.ts
import { Global, Module } from '@nestjs/common';
import { PrometheusService } from './prometheus.service';
import { PrometheusController } from './prometheus.controller';

/**
 * @Global because instrumentation is genuinely cross-cutting: chapter 06 adds
 * counters in auth, submissions and the database layer, and importing
 * PrometheusModule into each of those would be noise. This is the same
 * reasoning that makes a logger global.
 *
 * `exports` is the actual fix — without it nothing outside this module can
 * inject the service, and Nest throws at startup rather than at runtime.
 */
@Global()
@Module({
  controllers: [PrometheusController],
  providers: [PrometheusService],
  exports: [PrometheusService],
})
export class PrometheusModule {}
```

While you are here, make the controller use the declared content type:

```ts
// src/modules/prometheus/prometheus.controller.ts
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public, SkipEnvelope } from '../../common';
import { PrometheusService } from './prometheus.service';

@Controller('metrics')
export class PrometheusController {
  constructor(private readonly prometheusService: PrometheusService) {}

  /**
   * @Public because Prometheus presents no credentials. Chapter 13 §1 deals
   * with the consequence: on a public interface this endpoint hands anyone
   * your route inventory, traffic volumes and process uptime.
   *
   * @SkipEnvelope() because the global ResponseInterceptor would otherwise wrap
   * this in {success, message, meta, data}, which Prometheus cannot parse — it
   * would mark the target DOWN with a text-format error.
   *
   * Manual res.send() with a non-passthrough @Res() already bypasses the
   * interceptor, so the decorator is redundant TODAY. It is here because it
   * declares the intent rather than relying on a side-effect, and because that
   * side-effect disappears the moment someone switches to
   * @Res({ passthrough: true }) to get Nest's serialisation back. The same
   * reasoning put it on the health controller — see 08-health.md.
   */
  @Public()
  @SkipEnvelope()
  @Get()
  async getMetrics(@Res() res: Response): Promise<void> {
    res.setHeader('Content-Type', this.prometheusService.getContentType());
    res.send(await this.prometheusService.getMetrics());
  }
}
```

## 2. Interceptor or middleware — and why the obvious choice is wrong

The instinct is an interceptor. The repo already has the pattern: `src/common/api-response.module.ts`
registers `APP_INTERCEPTOR`, and `ResponseInterceptor` wraps every response. Copying that shape for
metrics looks right.

It is wrong here, and the reason is Nest's execution order:

```
middleware  ->  guards  ->  interceptors (pre)  ->  pipes  ->  handler
                                                                 |
            <-  filters  <-  interceptors (post)  <---------------
```

**Guards run before interceptors.** When a guard rejects a request, the interceptor never executes
— not its pre-handler half, and not its `catchError`. In this application that is not a corner case:

- `JwtAuthGuard` is registered as a global `APP_GUARD` in `src/modules/auth/auth.module.ts`, so
  **every 401 on every protected route** bypasses an interceptor.
- `ThrottlerGuard` is a global `APP_GUARD` from `src/common/throttling/throttling.module.ts`, so
  **every 429** bypasses it too — and the rate limiter firing is precisely the event you want a
  metric for.
- A request matching no route reaches no interceptor at all, so **404s are invisible**.

An interceptor-based RED metric would therefore report a healthy service while every login is
failing and the throttler is rejecting half your traffic.

Middleware does not have this problem. It runs first, and `res.on('finish')` fires after the
response is fully written — whatever produced it, guard or handler or filter. The cost is that
middleware has no `ExecutionContext`, so it cannot read decorator metadata; §6 handles that.

> So the natural design — an interceptor plus a `@SkipMetrics()` decorator to exclude health and
> metrics routes — is the wrong one, and wrong in the most expensive way: it under-counts precisely
> the failures you built the metric to catch, while looking entirely correct. This chapter uses
> middleware and a path exclusion list instead. An interceptor remains the right tool for
> handler-level context — the use case that ran, the authenticated user's plan tier — but it
> supplements the middleware rather than replacing it, which is what §6 builds.

## 3. The middleware

Follows the shape of `src/common/middleware/request-id.middleware.ts`: an exported factory function,
not a class, registered with `app.use()`.

```ts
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

    // Method only. The route is genuinely unknowable here: Express has not
    // matched a route yet (see resolveRoute below), and inventing a placeholder
    // would put a label on the gauge that never carries information.
    //
    // The binding constraint is that inc() and dec() must use an IDENTICAL
    // label set. prom-client keys a gauge's internal value by its label set, so
    // incrementing {method} and decrementing {method, route} would increment one
    // series and decrement a different one — the first climbs forever and the
    // second goes negative. Declaring this object once and using it for both
    // calls is what makes that mistake impossible.
    const inFlightLabels = { method: req.method };
    metrics.httpRequestsInFlight.inc(inFlightLabels);

    // 'finish' fires once the last byte is handed to the kernel. Use 'close'
    // as well, because a client that disconnects mid-response fires 'close'
    // without 'finish' — and without this the in-flight gauge leaks upward
    // forever, one unit per abandoned request, until the process restarts.
    let recorded = false;
    const record = (): void => {
      if (recorded) return;
      recorded = true;

      // Everything in here runs inside a response event listener, which is
      // OUTSIDE the request's promise chain — the response has already been
      // sent, so Nest's ApiExceptionFilter cannot see a throw from here. An
      // exception would surface as an `uncaughtException` and end the process.
      //
      // prom-client throws readily, and the likeliest trigger is a label-set
      // mismatch: passing a label the metric did not declare, or omitting one
      // it did. That is exactly the mistake you make while still editing
      // labelNames, so the window where this matters is the window you are in
      // right now.
      //
      // A missing sample is a gap in a graph. An uncaught exception is an
      // outage. Swallow it.
      try {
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
      } catch {
        // Deliberately silent. Logging here would need the logger, which would
        // make the metrics layer depend on the logging layer; and a label bug
        // repeats on every single request, so a log line would become the
        // loudest thing in your logs. Verify step 1 is how you notice instead:
        // the metric is simply absent from /api/v1/metrics.
      }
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
    typeof path === 'string' ? path : Array.isArray(path) ? path.join('|') : undefined;

  if (!pattern) {
    // No route matched at all. One fixed label value, so 404 scans from a bot
    // cannot create series.
    //
    // Narrower than it looks, and worth knowing before you build a 404 panel:
    // Nest on Express 5 registers a catch-all for the global prefix, so an
    // unknown path UNDER /api/v1 does match a route, and the label becomes that
    // catch-all's pattern — `/api/v1{/*splat}` — not this value. Only a request
    // outside the prefix entirely (`/nope`) reaches no route and lands here.
    //
    // So "how many 404s" is both labels:
    //   route=~"unmatched|.*splat.*"
    // Verify step 3a measures this on your own install rather than trusting it.
    return 'unmatched';
  }

  // Nest mounts routes on a sub-router when a global prefix is set, so
  // req.route.path may be the path WITHOUT the /api/v1 prefix while req.baseUrl
  // holds the prefix. Joining them yields the full pattern. Verify step 3
  // tells you which form your version produces — if the labels already start
  // with /api/v1, drop the baseUrl concatenation.
  return `${req.baseUrl ?? ''}${pattern}` || pattern;
}
```

Register it in `main.ts`, immediately after the request-ID middleware:

```ts
// src/main.ts
import { metricsMiddleware } from './common/middleware/metrics.middleware';
import { PrometheusService } from './modules/prometheus/prometheus.service';

// ...after app.use(requestIdMiddleware)

// Ordered deliberately:
//   requestIdMiddleware first, so a metrics failure still leaves a correlatable
//   request, and so the request context exists for anything downstream.
//   metricsMiddleware second, and still ahead of helmet, the body parser and
//   every guard — anything registered after it would be excluded from the
//   timing, and a 413 from the body-parser limit would go uncounted.
app.use(metricsMiddleware(app.get(PrometheusService)));
```

## 4. Choosing the buckets

```ts
buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
```

These are `prom-client`'s defaults, and they are kept here deliberately rather than by accident.
The reasoning, which is the part to copy when you instrument something else:

- **The dense end is where this API lives.** Most endpoints are a single indexed Postgres query and
  a JSON serialisation — tens of milliseconds. Six boundaries below 250ms means p50 and p95 are
  interpolated across narrow ranges, so the estimates are tight where you read them most.
- **0.25 and 0.5 straddle a plausible SLO.** If you later commit to "95% of reads under 300ms", there
  is a boundary either side of it. Without that, chapter 13's burn-rate alerts interpolate across a
  gap precisely where the threshold sits.
- **10s catches the CSV export.** `csv-export.service.ts` streams an entire form's submissions.
  Without a high boundary, every export lands in `+Inf` and you cannot tell a 12-second export from
  a 300-second one — which is the difference between slow and hung.
- **Eleven boundaries is affordable.** Twelve series (including `+Inf`) per method/route pair; §5
  does the arithmetic.

What to change and when: if you add an endpoint whose normal case is seconds rather than
milliseconds — a report generator, a bulk import — give it **its own histogram** with its own
buckets rather than widening these. One histogram cannot serve two populations well, and widening
the shared one degrades every fast endpoint's percentiles.

## 5. The cardinality this adds

```
http_requests_total              5 methods x 27 routes x ~6 codes       =   810
http_request_duration_seconds
  _bucket                        5 x 27 x 12 (11 boundaries + +Inf)     = 1,620
  _sum and _count                5 x 27 x 2                             =   270
http_requests_in_flight          5 methods (no route label — see §1)     =     5
                                                                  total ≈ 2,705
```

In practice far fewer, because most routes accept one method and return two or three status codes;
series only exist once actually observed. Expect a few hundred.

What is deliberately **not** a label, and where that information lives instead:

| Tempting label | Why not | Where it goes |
|---|---|---|
| `form_id` | Unbounded — one series per form, forever | A SQL query; [`21-dashboard.md`](../21-dashboard.md) already serves per-form stats |
| `user_id` | Unbounded, and personal data in a metrics endpoint that chapter 13 shows is publicly readable | Logs, via chapter 11 |
| The resolved path | Unbounded, identical problem to `form_id` | The route pattern is the aggregate you want |
| `request_id` | Unique per request — the pathological case | Logs. That is what `requestId` is for |
| An error message | Free text, unbounded, and frequently contains a UUID | Logs, and the `error_code` label in chapter 06 |

## 6. What middleware cannot do, and the interceptor that complements it

Middleware has no `ExecutionContext`, so there is no `Reflector`, which means no `@SkipMetrics()`
decorator and no reading of `@Public()`. That is why §3 uses a path prefix list.

If you later want metrics labelled by something only the handler knows — the use-case class that
ran, whether the authenticated user is on a paid plan — add an interceptor *alongside* the
middleware and accept that it sees only requests that reach a handler.

First the decorator. Same shape as `skip-envelope.decorator.ts`, because the next file depends on
both exports existing:

```ts
// src/common/decorators/skip-metrics.decorator.ts
import { SetMetadata } from '@nestjs/common';

/**
 * Opts a handler out of handler-level metrics.
 *
 * Note this does NOT opt out of the RED metrics in metrics.middleware.ts —
 * middleware cannot read decorator metadata (§2), so exclusions there are the
 * path list. Two mechanisms for two layers, deliberately.
 */
export const SKIP_METRICS_KEY = 'skipMetrics';
export const SkipMetrics = () => SetMetadata(SKIP_METRICS_KEY, true);
```

Add it to the barrel beside the others:

```ts
// src/common/index.ts
export * from './decorators/skip-metrics.decorator';
```

The metric it writes to, added alongside the three in §1 — a separate name, never the RED ones:

```ts
// src/modules/prometheus/prometheus.service.ts
  readonly handlerDuration: client.Histogram<'controller' | 'handler' | 'outcome'>;

  // ...in the constructor:
  this.handlerDuration = new client.Histogram({
    name: 'handler_duration_seconds',
    help: 'Controller handler execution time, by controller, handler and outcome.',
    // All three bounded by your source code: class names, method names, and two
    // outcomes. Cardinality is roughly (handlers x 2), which for 27 endpoints
    // is ~54 label sets per bucket.
    labelNames: ['controller', 'handler', 'outcome'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });
```

Then the interceptor:

```ts
// src/common/interceptors/handler-metrics.interceptor.ts
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { SKIP_METRICS_KEY } from '../decorators/skip-metrics.decorator';
import { PrometheusService } from '../../modules/prometheus/prometheus.service';

/**
 * Handler-level ENRICHMENT only.
 *
 * It must not touch http_requests_total or http_request_duration_seconds —
 * metrics.middleware.ts already records those, and incrementing the same
 * counter here would double-count every request that reaches a handler while
 * single-counting every guard rejection. The resulting error ratio would be
 * wrong in a direction that makes the service look healthier than it is.
 *
 * Give handler metrics their own names, e.g. handler_invocations_total.
 */
@Injectable()
export class HandlerMetricsInterceptor implements NestInterceptor {
  constructor(
    private readonly metrics: PrometheusService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    // Bail for non-HTTP contexts before touching anything HTTP-shaped. Same
    // first line as response.interceptor.ts:22, and for the same reason: a
    // scheduled task or a microservice message has no handler route.
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_METRICS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) return next.handle();

    // The labels middleware cannot produce: which controller and method
    // actually ran. Both are class/function names — bounded by your source
    // code, so safe as labels.
    const labels = {
      controller: context.getClass().name,
      handler: context.getHandler().name,
    };

    const startedAt = process.hrtime.bigint();

    return next.handle().pipe(
      // tap WITH AN OBSERVER OBJECT, not tap(fn).
      //
      // tap(fn) is shorthand for tap({next: fn}) and runs ONLY on success. An
      // exception thrown by the handler bypasses it completely, so a naive
      // tap(fn) records metrics for successful requests and nothing else —
      // precisely the silent under-count §2 exists to avoid, reintroduced one
      // layer down. Both callbacks, always.
      tap({
        next: () => this.record(labels, startedAt, 'success'),
        error: () => this.record(labels, startedAt, 'error'),
      }),
    );
  }

  private record(
    labels: { controller: string; handler: string },
    startedAt: bigint,
    outcome: 'success' | 'error',
  ): void {
    this.metrics.handlerDuration.observe(
      { ...labels, outcome },
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
  }
}
```

> `finalize()` instead of `tap({next, error})` also covers both paths and additionally fires on
> unsubscribe — a client disconnecting mid-request. That is arguably more correct; it also means a
> cancelled request is recorded as though it completed, so the outcome label lies. Use
> `tap({next, error})` when you want to distinguish outcomes, `finalize` when you only want timing
> and must never miss a request.

Register it the same way the response interceptor is registered — a module providing `APP_*` tokens,
per `src/common/api-response.module.ts`:

```ts
// src/common/api-response.module.ts
    { provide: APP_INTERCEPTOR, useClass: HandlerMetricsInterceptor },
```

Global interceptors run in registration order, so listing it after `ResponseInterceptor` means it
sees the raw handler return value rather than the envelope. For timing that is irrelevant; it
matters if you ever label on the response shape.

## Optional: `@willsoto/nestjs-prometheus`

`@willsoto/nestjs-prometheus@^7.0.0` is already in `package.json` and used nowhere in `src/`. If you
would rather not hand-roll §1, it gives you the registry, default metrics and a `/metrics` controller
declaratively:

```ts
// src/app.module.ts
import { PrometheusModule } from '@willsoto/nestjs-prometheus';

PrometheusModule.register({
  // Defaults to /metrics. The app's global prefix does NOT apply, because the
  // library registers its own controller — so this is the full path.
  path: '/metrics',
  // Makes the metric providers injectable everywhere, equivalent to the
  // @Global() in §1.
  global: true,
  defaultLabels: { app: 'open-form' },
  defaultMetrics: { enabled: true },
}),
```

Metrics become providers rather than service fields, and are injected by name:

```ts
// Declared in whichever module owns them
providers: [
  makeCounterProvider({
    name: 'http_requests_total',
    help: 'Total HTTP requests.',
    labelNames: ['method', 'route', 'status_code'],
  }),
],

// Injected by metric name — a string token, so a typo is a runtime failure
constructor(@InjectMetric('http_requests_total') private readonly counter: Counter<string>) {}
```

Two things to know before reaching for it, both verified against the installed copy rather than its
README:

- **Its peer dependency is `@prometheus-io/client`, not `prom-client`.** Check
  `node_modules/@willsoto/nestjs-prometheus/package.json`: it wants `@prometheus-io/client@^0.16.0`,
  which is the scoped republish of prom-client and is **not currently installed**. So the package in
  your `package.json` cannot actually be used today without adding that peer — and once you do, you
  have two client libraries in the tree exporting two different, structurally incompatible
  `Registry` classes. A metric created with `prom-client` cannot be registered against an
  `@prometheus-io/client` registry, and the type error that results is genuinely hard to read.
- **`makeCounterProvider` and friends omit `collect`** from the metric configuration. Chapter 06 §1
  uses a `collect()` callback for the database pool gauges — evaluated during the scrape, so the
  value is exact rather than up to a timer-interval stale. That pattern is not expressible through
  these providers; you would fall back to a timer, which is the weaker design.

The reason to hand-roll: §1 is about twenty lines, adds no dependency, keeps the registry decision
visible where you can reason about it, and leaves the `collect()` pattern available. The library
earns its place when you want many metrics declared across many modules without a central service to
hold them — which is a different problem from the one this application has.

### And the one that looks like a shortcut

`express-prom-bundle` is the genuinely tempting option, because it is three lines for full RED
metrics:

```bash
pnpm add express-prom-bundle
```

```ts
// src/main.ts
app.use(promBundle({ includeMethod: true, includePath: true }));
```

That produces `http_request_duration_seconds` with method, path and status labels, and it is a
reasonable thing to use. But read `includePath` against chapter 01 §4: it labels by the **resolved
path**, so `/api/v1/forms/9f3c…` is a label value and you get one permanent time series per form
your users ever create. The library ships a `normalizePath` option precisely because of this, and
configuring it correctly means writing the same pattern-matching that `resolveRoute` in §3 does — at
which point you have the work and the dependency.

Which is the real argument of this chapter. The three lines are not the hard part; knowing that
`includePath: true` is a cardinality bomb, and why, is.

## Verify

Restart the app, then:

```bash
# 1. The three metrics exist and are typed correctly
curl -s localhost:3000/api/v1/metrics | grep -E '^# TYPE http_'
# expected: http_requests_total counter
#           http_request_duration_seconds histogram
#           http_requests_in_flight gauge

# 2. They respond to traffic
for i in $(seq 1 5); do curl -s -o /dev/null localhost:3000/api/v1/forms; done
curl -s localhost:3000/api/v1/metrics | grep '^http_requests_total'
# expected: a series with status_code="401" and count 5 — the JwtAuthGuard
#           rejection. THIS is the line that proves §2: an interceptor-based
#           implementation would show nothing at all here

# 3. Route labels are patterns, not paths — the critical check
curl -s -o /dev/null "localhost:3000/api/v1/forms/9f3c0f1e-0000-4000-8000-000000000000"
curl -s localhost:3000/api/v1/metrics | grep 'http_requests_total' | grep -i form
# expected: route="/api/v1/forms/:formId"
# If you see the UUID, resolveRoute is reading the wrong field — stop and fix it
#   before this reaches production
# If you see route="/forms/:formId" without the prefix, your Nest version puts
#   the prefix in req.baseUrl; the concatenation in resolveRoute handles it

# 3a. The two 404 buckets. Express 5's catch-all means an unknown path INSIDE
#     the prefix is labelled with the catch-all pattern, not 'unmatched'
curl -s -o /dev/null localhost:3000/api/v1/no-such-endpoint   # inside the prefix
curl -s -o /dev/null localhost:3000/no-such-endpoint          # outside it
curl -s localhost:3000/api/v1/metrics | grep http_requests_total | grep -E 'splat|unmatched'
# expected: TWO series — route="/api/v1{/*splat}" and route="unmatched", both 404.
#           Any panel counting 404s has to match both; the api-health dashboard
#           uses route=~"unmatched|.*splat.*"

# 4. Health and metrics are excluded
curl -s localhost:3000/health/live > /dev/null
curl -s localhost:3000/api/v1/metrics | grep -c 'route="/health/live"'
# expected: 0

# 5. The in-flight gauge returns to zero, with a single `method` label
curl -s localhost:3000/api/v1/metrics | grep '^http_requests_in_flight'
# expected: http_requests_in_flight{method="GET",app="open-form"} 0
# A value stuck ABOVE zero means one of two things:
#   - the 'close' listener is missing, so abandoned requests never decrement
#   - inc() and dec() are using different label sets, so they are incrementing
#     and decrementing two different series (§3)
# A NEGATIVE value is always the second cause

# 6. The histogram's +Inf bucket equals its count (chapter 03 §4)
curl -s localhost:3000/api/v1/metrics | grep 'http_request_duration_seconds' | grep -E '\+Inf|_count'
# expected: matching values per label set

# 7. Prometheus has ingested them — allow one scrape interval
sleep 20
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=sum by (route) (rate(http_requests_total[5m]))' | jq -r '.data.result[] | "\(.metric.route) \(.value[1])"'
# expected: one line per route you exercised, with a small per-second rate

# 8. Count the cost of what you just added
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=prometheus_tsdb_head_series' | jq -r '.data.result[0].value[1]'
# expected: a few hundred more than chapter 04 step 6. If it is thousands more,
#           a label is unbounded — find it with:
#   topk(5, count by (__name__)({__name__=~"http_.*"}))
```

Steps 2 and 3 are the ones that matter. Step 2 demonstrates the guard-ordering argument with real
numbers, and step 3 catches the cardinality mistake while it is still cheap to fix.

## If you skip this

Prometheus keeps scraping an endpoint that reports CPU and heap and nothing about whether the
service works. You will find out that submissions are failing when a user emails you, and the
monitoring stack will show a perfectly healthy process the entire time — because a Node process
serving 100% errors uses less CPU than one serving traffic successfully.

---

Previous: [04 — PromQL](./04-promql.md) · Next: [06 — Domain & database metrics](./06-domain-and-db-metrics.md)
