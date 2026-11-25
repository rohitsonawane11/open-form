# 01 — Why observability, and what to measure

## Why

You already have two of the three things people mean by "monitoring" and may not realise it.

[`08-health.md`](../08-health.md) gave you `/health/live` and `/health/ready`. Those answer one
question — *is this process able to serve traffic right now* — and they answer it as a boolean, for
the benefit of an orchestrator, not a human.

[`04-logger.md`](../04-logger.md) gave you structured logs. Those answer *what happened in this one
request*, provided you already know which request to look at.

Neither answers the question you will actually be asked at 2am: **is the service broken, for whom,
since when, and is it getting worse.** That question needs numbers over time, and that is what the
rest of this series builds.

## 1. Monitoring versus observability

The distinction is overused in marketing and still worth knowing, because it tells you what to
instrument.

**Monitoring** is checking known failure modes. You decided in advance that disk above 90% is bad,
so you watch disk. It works when you can enumerate the ways your system breaks.

**Observability** is being able to answer questions you did not anticipate, without shipping new
code. You did not predict that submissions to one specific published form would start failing at
422 after a schema edit — but if your metrics carry an `outcome` label and your logs carry a
`requestId`, you can find out in five minutes rather than adding a `console.log` and redeploying.

The practical difference is where you spend effort: monitoring pushes you towards *more alerts*,
observability pushes you towards *richer, better-labelled signals and fewer alerts*. This series
leans the second way.

## 2. The three pillars, and what each is bad at

| Pillar | Answers | Costs | Bad at |
|---|---|---|---|
| **Metrics** | "How many, how fast, how often — over time" | Tiny and constant per series | Explaining a single request. A metric is an aggregate; it has lost the detail by construction |
| **Logs** | "What exactly happened in this one request" | Grows with traffic, linearly and brutally | Trends. Counting log lines to get a rate is slow, expensive, and usually wrong |
| **Traces** | "Where did the time go across services" | High, usually sampled | Anything where you only have one service. With a single process, a trace is a stack of spans telling you what a flame graph would |

This series does metrics and logs, in that order, and skips traces. Tracing earns its keep when a
request crosses service boundaries. OpenForms is one NestJS process talking to one Postgres; a
query-duration histogram plus a `requestId` in the logs gets you ninety per cent of what a trace
would, at a fraction of the setup.

> The pillars are not interchangeable, and the most common expensive mistake in this space is
> using logs as metrics — shipping every request as a log line and then counting them in a log
> query to get a request rate. A counter costs a few bytes per scrape, forever. Counting ten
> million log lines costs ten million log lines. If you find yourself about to write a LogQL
> aggregation over every request, you want a metric.

## 3. What to measure: RED and USE

Do not start from "what can I measure". Start from one of two checklists, chosen by what the thing
*is*.

### RED — for things that serve requests

Applies to your NestJS app, and to every endpoint in it.

| Letter | Metric | For this app |
|---|---|---|
| **R**ate | Requests per second | `rate(http_requests_total[5m])` |
| **E**rrors | Failing requests per second | the same, filtered to `status_code=~"5.."` |
| **D**uration | Latency distribution | `histogram_quantile` over `http_request_duration_seconds` |

Three metrics. They are enough to detect, and roughly localise, the large majority of outages that
users notice. Chapter 05 implements exactly these.

The reason RED works is that it mirrors how failure is experienced: either requests stop arriving
(rate collapses), or they arrive and fail (errors climb), or they arrive and succeed too slowly to
be useful (duration climbs). There is no fourth way for an HTTP service to be broken from the
outside.

### USE — for things that are resources

Applies to Postgres, the connection pool, CPU, memory, disk, and the Node event loop.

| Letter | Metric | Example here |
|---|---|---|
| **U**tilisation | Fraction of time busy, or fraction of capacity used | Pool connections in use ÷ pool max |
| **S**aturation | Queued work that cannot be served yet | Requests waiting for a free connection |
| **E**rrors | Error events | Connection acquisition timeouts |

Saturation is the one people skip, and it is the one that gives you warning. Utilisation at 100% is
a fact; a growing queue in front of it is a prediction. Your pool is a good example — chapter 06
notes that no `poolSize` is configured anywhere today, so `node-postgres` applies its default
maximum of 10. Ten concurrent slow queries and every subsequent request waits, with no metric
presently able to tell you that is what is happening.

### Which to use when

Apply RED to anything with a queue of requests in front of it, USE to anything with a finite
capacity. Your app is RED. Your database is both: RED from the app's point of view (queries per
second, failures, duration) and USE from its own (connections, locks, disk).

## 4. Cardinality — the thing that kills Prometheus

This is the one concept worth understanding before you write a single metric, because it is the
mistake that is expensive to undo.

Prometheus does not store "a metric". It stores a **time series** per unique combination of metric
name and label values. Each series costs memory while it is active and disk for as long as it is
retained.

```
http_requests_total{method="GET", route="/api/v1/forms", status_code="200"}   -> one series
http_requests_total{method="GET", route="/api/v1/forms", status_code="500"}   -> a second series
```

The series count is the **product** of the distinct values of every label:

```
series = (methods) x (routes) x (status codes)
       =    5       x   27     x      6        = 810
```

810 series is nothing. Prometheus will hold millions. Now add one well-intentioned label:

```
series = 5 x 27 x 6 x (form_id)
```

`form_id` is a UUID. Its cardinality is "however many forms your users create" — unbounded, growing
forever, and every value creates a permanent series because Prometheus keeps retired series on disk
until retention expires. A thousand forms makes that 810,000 series. A hundred thousand forms kills
the process, and it does so by exhausting memory during a scrape, which means it dies at your
busiest moment rather than quietly.

The rules that follow from this:

- **Never** put a UUID, email, IP address, raw URL, session ID, or free-text error message in a
  label. These are the classic six.
- Route labels use the **pattern** (`/api/v1/forms/:formId`), never the resolved path
  (`/api/v1/forms/9f3c...`). Chapter 05 shows how to read the pattern out of Express.
- Status goes in as `status_code="500"` or, better, a bucketed `status_class="5xx"` when you do not
  need the exact code.
- If you want per-form numbers, that is a database query against your `submissions` table — a
  product analytics question, which [`21-dashboard.md`](../21-dashboard.md) already answers. It is
  not a monitoring question.
- The test to apply before adding a label: *can I write down the complete list of values this will
  ever take?* If not, it is not a label. It might be a log field, which is exactly what logs are
  for and what chapter 11 sets up.

> High cardinality is not a performance tuning issue you fix later. A single bad label shipped to
> production is the most common cause of a Prometheus that has to be wiped and restarted.

## 5. Symptoms, not causes

The last principle, and the one that decides whether your pager is useful or ignored.

Alert on what a user can feel. "Submission success rate dropped below 99%" is a symptom. "CPU is at
85%" is a cause — and it is a cause that is usually fine, since a well-utilised box is the point of
paying for it.

Cause-based alerts have two failure modes, and both are fatal to trust:

- **They fire when nothing is wrong.** CPU spikes during a CSV export. Memory sits high because V8
  has no reason to collect yet. Every false page trains you to ignore the next one.
- **They miss real outages.** CPU is low, memory is fine, and every submission is returning 500
  because of a bad migration. Nothing in your resource dashboard moves.

Causes belong on **dashboards**, where they help you explain a symptom you are already looking at.
Symptoms belong in **alerts**. Chapter 12 builds four symptom alerts and explains why the obvious
fifth one — CPU — is deliberately absent.

## Verify

Nothing to install yet. Check that you can state the following without looking back; if you cannot,
reread the relevant section, because the rest of the series assumes them.

```bash
# 1. Which three metrics does RED name, and which one of them tells you a deploy
#    has broken something that still returns 200?
# expected: rate, errors, duration — duration, because a 200 served in 30 seconds
#           is an outage that no error counter will show you

# 2. Why can route="/api/v1/forms/9f3c-..." not be a label value?
# expected: unbounded cardinality — one permanent time series per form ever created

# 3. Your app is at 95% CPU and all requests succeed in 40ms. Is that an alert?
# expected: no. It is a dashboard line. Nothing a user can feel has changed

# 4. You need to know why submission 9f3c failed at 14:02. Metric, log, or trace?
# expected: log. A metric cannot describe a single request — it is an aggregate
```

## If you skip this

You will instrument whatever `prom-client` makes easy rather than what answers questions, and you
will put a `form_id` or a raw path in a label because nothing stops you — the metric appears, the
dashboard looks richer, and the problem surfaces weeks later as an out-of-memory kill during peak
traffic. You will also end up with alerts on CPU and memory, which fire during every CSV export and
stay silent during every real outage, and within a fortnight you will have muted the channel.

---

Next: [02 — Prometheus setup](./02-prometheus-setup.md)
