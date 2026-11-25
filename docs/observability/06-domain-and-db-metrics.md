# 06 — Domain and database metrics

## Why

Chapter 05 tells you *that* requests are failing. It cannot tell you *why*, and for a form-builder
API the two most likely answers are "the database ran out of connections" and "something is wrong
with one specific form's validation". Neither is visible in RED metrics.

This chapter adds the USE half from [chapter 01 §3](./01-why-observability.md) for the database, and
a small set of domain metrics that answer product questions a dashboard should be able to answer
without a SQL console.

> As in chapter 05, this TypeScript is yours to type and has not been compiled. Method names and
> paths are taken from the current working tree.

## 1. The pool, and why it is your first incident

This is the highest-value metric in the chapter, so it comes first.

`src/database/data-source.options.ts` configures no pool size. There is no `poolSize`, no
`extra: { max }`, nothing. So `node-postgres` applies its default:

```
max connections = 10
```

Ten. That is the total number of queries this process can have in flight at once, across every
endpoint. The eleventh request does not fail — it **waits**, silently, for a connection to be
returned. Which means:

- Latency climbs on endpoints that are themselves fast, because the time is spent queueing before
  the query starts.
- The RED duration histogram shows it, but attributes it to the wrong cause — every route slows
  down together, so it looks like "the whole app got slow" rather than "there is a queue".
- Nothing in `collectDefaultMetrics()` shows the queue. Event loop lag will not move: waiting on a
  pool is an idle await, not blocked CPU.

Ten slow queries — one unindexed `submissions` scan from a CSV export, say — and the entire API
stalls behind them with no signal explaining it. That is the scenario these metrics exist for.

```ts
// src/modules/prometheus/db-metrics.service.ts
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import * as client from 'prom-client';
import { PrometheusService } from './prometheus.service';

/**
 * Pool gauges, read from the underlying `pg` Pool at scrape time.
 *
 * `collect()` is the important part of the design. A gauge you .set() on a
 * timer is stale by up to the timer interval and costs a timer; a gauge with a
 * collect() callback is evaluated by prom-client during register.metrics(),
 * which is to say exactly when Prometheus asks. For a value that can be read
 * cheaply and synchronously — which these three can — that is strictly better.
 *
 * Do not do this for anything expensive. collect() runs inside the scrape, so a
 * slow query here makes the whole /metrics endpoint slow, then time out, then
 * the target goes DOWN. §4 shows the pattern for values that need a query.
 */
@Injectable()
export class DbMetricsService implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly prometheus: PrometheusService,
  ) {}

  onModuleInit(): void {
    const registry = this.prometheus.getRegistry();

    // TypeORM's postgres driver holds the node-postgres Pool on `master`.
    // This is an internal field, not public API, so it is read defensively and
    // in one place — if a TypeORM upgrade moves it, this file breaks rather
    // than six call sites. The cast is the honest version of what is happening.
    const pool = (): { totalCount: number; idleCount: number; waitingCount: number } | undefined => {
      const driver = this.dataSource.driver as unknown as { master?: unknown };
      const master = driver.master as
        | { totalCount?: number; idleCount?: number; waitingCount?: number }
        | undefined;
      if (!master || typeof master.totalCount !== 'number') return undefined;
      return {
        totalCount: master.totalCount,
        idleCount: master.idleCount ?? 0,
        waitingCount: master.waitingCount ?? 0,
      };
    };

    new client.Gauge({
      name: 'db_pool_connections_total',
      help: 'Connections currently held by the pool, idle or in use.',
      registers: [registry],
      collect(): void {
        const p = pool();
        if (p) this.set(p.totalCount);
      },
    });

    new client.Gauge({
      name: 'db_pool_connections_idle',
      help: 'Pool connections open but not currently serving a query.',
      registers: [registry],
      collect(): void {
        const p = pool();
        if (p) this.set(p.idleCount);
      },
    });

    /**
     * THE metric in this file.
     *
     * Anything above zero means a request is blocked waiting for a connection
     * — saturation in the USE sense, and the leading indicator of a stall.
     * It moves before latency does, which is what makes it worth alerting on
     * (chapter 12 §7) while utilisation is not.
     */
    new client.Gauge({
      name: 'db_pool_connections_waiting',
      help: 'Requests queued waiting for a free pool connection.',
      registers: [registry],
      collect(): void {
        const p = pool();
        if (p) this.set(p.waitingCount);
      },
    });
  }
}
```

That needs one addition to the service from chapter 05:

```ts
// src/modules/prometheus/prometheus.service.ts

  /**
   * Exposed so collaborators can register their own metrics against the one
   * registry this process renders. The alternative — defining every metric in
   * this class — makes it a dumping ground that every feature module edits.
   *
   * Returning the Registry rather than the metrics means callers must pass
   * `registers: [registry]`, which is the ceremony that prevents the
   * global-registry bug described in chapter 05 §1.
   */
  getRegistry(): client.Registry {
    return this.registry;
  }
```

### Then configure the pool

Metrics tell you the queue exists; they do not size it. Both of these belong in
`data-source.options.ts`:

```ts
// src/database/data-source.options.ts
  extra: {
    // Postgres' own default max_connections is 100, shared across every client.
    // Size this as: (max_connections - admin headroom) / number of app
    // instances. 20 per instance is reasonable for a handful of instances
    // against a default Postgres; more instances means fewer each, and the
    // arithmetic is yours to do rather than a number to copy.
    max: 20,
    // Fail rather than queue forever. Without this a saturated pool turns into
    // requests that hang until the client gives up, which is indistinguishable
    // from a hung server and produces no error metric at all. With it you get a
    // fast, countable failure.
    connectionTimeoutMillis: 5000,
    // Return idle connections to Postgres so a traffic spike does not leave
    // 20 idle backends per instance holding memory.
    idleTimeoutMillis: 30000,
  },
```

Having set `max`, expose it, or the utilisation query has no denominator:

```ts
new client.Gauge({
  name: 'db_pool_connections_max',
  help: 'Configured maximum pool size.',
  registers: [registry],
  collect(): void {
    this.set(poolMax);
  },
});
```

```promql
# Utilisation (USE: the U). Fine as a dashboard line.
db_pool_connections_total / db_pool_connections_max

# Saturation (USE: the S). This is the alert. Chapter 12 §7.
db_pool_connections_waiting > 0
```

## 2. Query duration and failures

A histogram over every query, via a TypeORM logger. This is the one piece of instrumentation that
needs care, because the obvious implementation creates unbounded cardinality.

```ts
// src/database/metrics.logger.ts
import type { Logger as TypeOrmLogger, QueryRunner } from 'typeorm';
import type * as client from 'prom-client';

/**
 * A TypeORM Logger that records query metrics.
 *
 * The cardinality decision is the whole point of this file. A query's SQL text
 * is unbounded — every distinct parameter count, every generated query builder
 * permutation is a new string. It can never be a label.
 *
 * So the only label is `operation`: the leading SQL verb, which has about six
 * possible values. That is enough to answer "are writes slow or reads slow",
 * which is the question a dashboard needs. "Which exact query is slow" is a
 * question for pg_stat_statements and the postgres_exporter in chapter 08 —
 * a database question, answered with database tools.
 */
export class MetricsQueryLogger implements TypeOrmLogger {
  constructor(
    private readonly duration: client.Histogram<'operation'>,
    private readonly errors: client.Counter<'operation'>,
    private readonly delegate?: TypeOrmLogger,
  ) {}

  logQuery(query: string, parameters?: unknown[], queryRunner?: QueryRunner): void {
    this.delegate?.logQuery(query, parameters, queryRunner);
  }

  /**
   * TypeORM calls this only when `maxQueryExecutionTime` is configured, and
   * passes the elapsed milliseconds. Without that option this method never
   * fires and the histogram stays empty — see Verify step 2.
   */
  logQuerySlow(time: number, query: string, parameters?: unknown[], queryRunner?: QueryRunner): void {
    // Milliseconds in, seconds out. Chapter 03 §6.
    this.duration.observe({ operation: operationOf(query) }, time / 1000);
    this.delegate?.logQuerySlow(time, query, parameters, queryRunner);
  }

  logQueryError(error: string | Error, query: string, parameters?: unknown[], queryRunner?: QueryRunner): void {
    this.errors.inc({ operation: operationOf(query) });
    this.delegate?.logQueryError(error, query, parameters, queryRunner);
  }

  logSchemaBuild(message: string, queryRunner?: QueryRunner): void {
    this.delegate?.logSchemaBuild(message, queryRunner);
  }
  logMigration(message: string, queryRunner?: QueryRunner): void {
    this.delegate?.logMigration(message, queryRunner);
  }
  log(level: 'log' | 'info' | 'warn', message: unknown, queryRunner?: QueryRunner): void {
    this.delegate?.log(level, message, queryRunner);
  }
}

/**
 * First word of the statement, uppercased, and anything unrecognised collapsed
 * to 'other'. The allow-list is what bounds the label: without it, a malformed
 * or unusual statement contributes its first token as a brand new label value.
 */
const KNOWN = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'BEGIN', 'COMMIT', 'ROLLBACK']);

function operationOf(query: string): string {
  const first = query.trimStart().split(/\s+/, 1)[0]?.toUpperCase() ?? '';
  return KNOWN.has(first) ? first : 'other';
}
```

> `logQuerySlow` only receives queries slower than `maxQueryExecutionTime`, so this histogram
> measures the **tail**, not the distribution. That is a real limitation and an acceptable one: a
> hook on every query costs something on the hot path, and the tail is what you investigate. Set
> `maxQueryExecutionTime: 50` and read it as "queries over 50ms". If you want the true distribution,
> instrument at the repository level in the services that matter rather than globally.

## 3. Domain metrics

The ones that answer questions about the product rather than the process. Keep the set small —
every metric is something to maintain, and a dashboard with forty panels gets read as carefully as
one with none.

### Submissions

`submit()` at `src/modules/submissions/submissions.service.ts:77` is the hot path and the product's
core event.

```ts
// In SubmissionsService, injected via the constructor
constructor(
  // ...existing dependencies
  private readonly metrics: PrometheusService,
) {}

// Defined once in PrometheusService alongside the HTTP metrics:
readonly formSubmissionsTotal = new client.Counter({
  name: 'form_submissions_total',
  help: 'Form submissions received, by outcome.',
  /**
   * `outcome`, and deliberately NOT `form_id`.
   *
   * form_id is a UUID: one permanent series per form your users ever create
   * (chapter 01 §4). The question it would answer — "how many submissions did
   * form X get" — is a product analytics question with an exact answer already
   * available from `SELECT count(*) FROM submissions WHERE form_id = ...`, and
   * 21-dashboard.md already serves it. Monitoring answers "is submission
   * working", which needs no form_id at all.
   *
   * Bounded values: accepted | validation_failed | honeypot | rate_limited |
   * idempotent_replay | form_closed
   */
  labelNames: ['outcome'],
  registers: [this.registry],
});

// At each exit point of submit(), exactly one increment:
this.metrics.formSubmissionsTotal.inc({ outcome: 'accepted' });
```

The label values map onto the rejection paths `submit()` already has — answer validation, the
honeypot field, the form-wide ceiling in `form-ceiling.service.ts`, and the idempotency replay. The
value of splitting them: a spike in `validation_failed` on a form that was working yesterday means
somebody edited a published schema, which is a product bug. A spike in `honeypot` means a bot
found you. Both look identical in `http_requests_total` — a rise in 422s — and they need different
responses.

```ts
// Payload size. A histogram, because the mean is useless here: one 200 KiB
// submission among a thousand 2 KiB ones is exactly what you want to see, and
// the mean hides it. Buckets span the body limit configured in main.ts
// (256 KiB), so the top bucket is "approaching the limit".
readonly submissionPayloadBytes = new client.Histogram({
  name: 'submission_payload_bytes',
  help: 'Size of accepted submission payloads in bytes.',
  buckets: [256, 1024, 4096, 16384, 65536, 262144],
  registers: [this.registry],
});
```

### Authentication

```ts
readonly authAttemptsTotal = new client.Counter({
  name: 'auth_attempts_total',
  help: 'Authentication attempts, by outcome.',
  /**
   * This is a security metric as much as an availability one. A sustained rise
   * in `invalid_credentials` across many distinct emails is credential
   * stuffing, and it is visible here minutes before it is visible anywhere
   * else.
   *
   * Note what is absent: no email, no IP, no user_id. All three are unbounded,
   * and all three are personal data on an endpoint chapter 13 shows is
   * publicly readable. An IP-level view is a logs question — chapter 11.
   *
   * Bounded values: success | invalid_credentials | unverified | locked
   */
  labelNames: ['outcome'],
  registers: [this.registry],
});
```

`AuthService.validateUser` at `src/modules/auth/auth.service.ts:17` returns `User | null`, so both
outcomes are already distinguished there — one increment per branch.

### Active sessions

```ts
/**
 * A gauge over the `sessions` table.
 *
 * This one needs a query, so it must NOT use a collect() callback — that would
 * put a database round trip inside every Prometheus scrape, and a slow query
 * would take the /metrics endpoint down with it (§1). An interval that refreshes
 * it out of band is the right shape.
 *
 * 30s against a 15s scrape means a value at most one scrape stale, which for
 * "roughly how many people are logged in" is ample precision.
 */
@Injectable()
export class SessionMetricsService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    private readonly prometheus: PrometheusService,
  ) {}

  onModuleInit(): void {
    const gauge = new client.Gauge({
      name: 'active_sessions',
      help: 'Sessions not yet expired or revoked.',
      registers: [this.prometheus.getRegistry()],
    });

    const refresh = async (): Promise<void> => {
      try {
        gauge.set(await this.sessions.count({ where: { expiresAt: MoreThan(new Date()) } }));
      } catch {
        // Swallow deliberately. A metrics refresh must never surface as an
        // unhandled rejection that takes the process down — the gauge simply
        // goes stale, and `up` plus the DB metrics will already be showing the
        // real problem.
      }
    };

    void refresh();
    this.timer = setInterval(() => void refresh(), 30_000);
    // Do not hold the event loop open on shutdown. Without unref(), Nest's
    // enableShutdownHooks() waits on this timer and SIGTERM takes 30 seconds.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
```

> `PENDING.md §5` records that nothing cleans up expired `auth_tokens` and `sessions` rows, so both
> grow unbounded. This gauge counts only unexpired sessions, so it will not show that growth. If you
> want the table size itself, that is `pg_stat_user_tables` from the `postgres_exporter` in
> chapter 08 — and it is the metric that would have caught the missing cleanup job.

## 4. Where to put each metric

A rule that saves arguments later:

| Metric kind | Lives in | Why |
|---|---|---|
| HTTP RED | Middleware (chapter 05) | Must see guard rejections and 404s |
| Pool gauges | A `collect()` callback | Cheap, synchronous, and wants to be exact at scrape time |
| Query duration | TypeORM logger | The only place every query passes through |
| Domain counters | The service method that owns the decision | The branch that decides the outcome is the only place that knows it |
| Table-level gauges | A timer, or an exporter | Needs a query; must not run inside a scrape |

The one firm rule: **anything requiring I/O must not be in a `collect()` callback.** A scrape that
blocks on the database turns a slow query into a DOWN target, which turns one problem into two.

## Verify

```bash
# 1. Pool metrics appear and are plausible
curl -s localhost:3000/api/v1/metrics | grep '^db_pool_'
# expected: db_pool_connections_total around 1-2 at idle, idle equal to it,
#           waiting 0. If total is 0, TypeORM has not opened a connection yet —
#           hit an endpoint that queries and look again

# 2. The query histogram is wired. Empty is the EXPECTED failure here
curl -s localhost:3000/api/v1/metrics | grep -c '^db_query_duration_seconds'
# expected: 0 until you set maxQueryExecutionTime in data-source.options.ts —
#           logQuerySlow is never called without it, which is §2's caveat

# 3. Domain counters only appear once incremented. prom-client emits nothing
#    for a counter with labels that have never been used
curl -s -X POST localhost:3000/api/v1/auth/login \
  -H 'content-type: application/json' -d '{"email":"nobody@example.com","password":"wrong"}' -o /dev/null
curl -s localhost:3000/api/v1/metrics | grep '^auth_attempts_total'
# expected: auth_attempts_total{outcome="invalid_credentials",app="open-form"} 1

# 4. Prove the pool queue is real — the point of §1.
#    Hammer an endpoint that queries, concurrently, well past the pool max
for i in $(seq 1 50); do curl -s -o /dev/null localhost:3000/api/v1/public/forms/does-not-exist & done; wait
curl -s localhost:3000/api/v1/metrics | grep 'db_pool_connections_waiting'
# expected: 0 by the time you read it (the burst is over), but watch it live in
#   Grafana after chapter 10 and you will see it spike above zero

# 5. No unbounded labels crept in
curl -s localhost:3000/api/v1/metrics | grep -E 'form_submissions_total|auth_attempts_total' | grep -cE '[0-9a-f]{8}-[0-9a-f]{4}'
# expected: 0 — any UUID in a label value is the mistake from chapter 01 §4

# 6. Scrape duration has not degraded. This is the collect() sanity check
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=scrape_duration_seconds{job="nestjs-open-form"}' | jq -r '.data.result[0].value[1]'
# expected: under 0.05. Climbing towards scrape_timeout (5s) means something
#           in a collect() callback is doing I/O
```

Step 6 is the one people forget. A `collect()` callback that quietly does a database round trip
shows up here and nowhere else, until the day it times out.

## If you skip this

The pool stays at its undocumented default of 10 with no visibility into the queue, and your first
load-related incident presents as "every endpoint got slow at once" with no metric distinguishing it
from a slow database, a slow network, or a CPU problem. You will also have no way to tell a
validation regression from a bot attack, because both arrive as a rise in 422s.

---

Previous: [05 — Instrumenting NestJS](./05-instrumenting-nestjs.md) · Next: [07 — Runtime metrics](./07-runtime-metrics.md)
