# 04 — PromQL

## Why

Every panel, every alert and every recording rule in the rest of this series is a PromQL
expression. It is a small language with an unusual type system, and the handful of mistakes it
invites are all silent — they return a number, the graph draws, and the number is wrong.

Some expressions here query `http_requests_total`, which does not exist until chapter 05. They
still parse, and you can run them now to see an empty result rather than an error.

## 1. The type system

Four types. Knowing which one an expression returns explains most of PromQL's error messages.

| Type | What it is | Example |
|---|---|---|
| **Instant vector** | One value per series, at one instant | `nodejs_heap_size_used_bytes` |
| **Range vector** | A *series of values over a window*, per series | `nodejs_heap_size_used_bytes[5m]` |
| **Scalar** | A single number, no labels | `42`, `time()` |
| **String** | Rarely used | `"open-form"` |

The rule that explains nearly every confusing error:

> **A range vector cannot be graphed.** It is an intermediate value. It must be reduced to an
> instant vector by a function — `rate`, `increase`, `avg_over_time`, `max_over_time` — before
> anything can plot it.

Try `nodejs_heap_size_used_bytes[5m]` in the Graph tab and Prometheus refuses:
`invalid expression type "range vector" for range query, must be Scalar or instant Vector`. The
`[5m]` is not "show me the last 5 minutes" — the time range of a graph is set by the time picker.
`[5m]` is "for each evaluation step, hand the function the 5 minutes of raw samples preceding it".

## 2. Selecting series

```promql
# Every series with this name
http_requests_total

# Exact label match
http_requests_total{status_code="500"}

# Negation
http_requests_total{status_code!="200"}

# Regex match — anchored at both ends automatically, so "5.." means exactly
# three characters, not "contains a 5"
http_requests_total{status_code=~"5.."}

# Regex negation
http_requests_total{route!~"/health.*"}

# Multiple matchers are ANDed
http_requests_total{method="POST", status_code=~"5..", job="nestjs-open-form"}

# The metric name is itself a label, so this is legal and occasionally useful
{__name__=~"nodejs_.*", app="open-form"}

# Shift the lookback — compare now against a week ago
http_requests_total offset 1w

# Pin to an absolute instant, regardless of the dashboard's time picker
http_requests_total @ 1700000000
```

Two things that catch people:

- **Regexes are fully anchored.** `route=~"/api"` matches only the literal string `/api`. You want
  `route=~"/api.*"`.
- **An empty-string matcher matches missing labels.** `{route=""}` selects series that have no
  `route` label at all, which is how you find samples that escaped your labelling.

## 3. `rate`, `irate`, `increase`

The three counter functions. `rate` is the one you want in nearly every case.

```promql
# Per-second average rate of increase over 5 minutes, per series.
# Handles counter resets: any decrease is treated as a restart and the lost
# value is added back, so a deploy does not read as a negative spike.
rate(http_requests_total[5m])

# Total increase over the window. Exactly rate(...) x window_seconds, with the
# same reset handling. Use it for "how many errors in the last hour" where a
# per-second figure of 0.003 is unreadable.
increase(http_requests_total[1h])

# Rate computed from only the LAST TWO samples in the window. Extremely
# responsive, extremely noisy. Legitimate only for a fast-moving debug graph you
# are watching live. Never in an alert: it will fire on a single scrape blip.
irate(http_requests_total[5m])
```

### Why the window must be at least 4x the scrape interval

`rate()` needs at least two samples inside the window to compute anything, and returns empty if it
has fewer. At a 15s scrape interval a `[30m]` window holds 120 samples — plenty. A `[20s]` window
holds one or two, and a single missed scrape makes it empty, so your graph develops gaps and your
alert silently stops evaluating.

The convention is **at least four scrape intervals**, so 1m minimum at 15s, and `[5m]` as the
default for everything. Wider windows smooth more and lag more: a `[1h]` rate takes roughly half an
hour to reflect a change. Alert on `[5m]`, graph long history on `[30m]`.

In Grafana, prefer `$__rate_interval` over a literal, which is chapter 10's subject — it adapts the
window to the zoom level so a graph does not go empty when you zoom in.

> `rate()` extrapolates to the window edges, so the result can be fractionally higher than the raw
> counter difference, and `increase()` on a slow counter can report 2.4 events. This is expected and
> the reason `increase()` output is not an integer. Do not "fix" it with `round()` in an alert
> threshold; set the threshold with the extrapolation in mind.

## 4. Aggregation

Aggregation operators collapse series by dropping labels.

```promql
# Total request rate for the whole service — all labels dropped
sum(rate(http_requests_total[5m]))

# Keep the labels you want to see, drop the rest
sum by (route) (rate(http_requests_total[5m]))

# Same thing from the other direction: keep everything EXCEPT these.
# `without` survives a new label being added upstream; `by` silently ignores it.
sum without (instance, method) (rate(http_requests_total[5m]))

# Other operators: avg, min, max, count, stddev, quantile
count(up == 1)                                  # how many targets are healthy
max by (route) (rate(http_requests_total[5m]))  # busiest route
topk(5, sum by (route) (rate(http_requests_total[5m])))  # the five busiest
```

### `sum(rate(...))`, never `rate(sum(...))`

The ordering rule, and it is not stylistic.

`rate()` needs to see each individual counter to detect its resets. `sum()` across instances
destroys that: if instance A restarts while B keeps climbing, the summed series dips, and `rate()`
reads the dip as a reset on a counter that never reset — inventing a spike. Also, `sum()` returns an
instant vector, so `rate(sum(...))` is a type error anyway, which is the error message that teaches
you the rule.

**Rate first, aggregate second. Always.**

## 5. Percentiles from histograms

```promql
# p95 latency across the whole service.
# Read it inside out:
#   rate(..._bucket[5m])  per-second rate for every bucket, per series
#   sum by (le)           add the buckets elementwise across instances/routes,
#                         keeping ONLY `le` — histogram_quantile needs `le` and
#                         nothing else to identify the distribution
#   histogram_quantile    interpolate within the bucket holding the 95th pct
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))

# p99 per route — add `route` to the `by` clause. Every label you keep is a
# separate distribution, so this computes one p99 per route, correctly.
histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

# The mean. Cheap, aggregatable, and hides every outlier — which is why it is a
# supporting number, never the headline one.
sum(rate(http_request_duration_seconds_sum[5m]))
  / sum(rate(http_request_duration_seconds_count[5m]))
```

Forgetting `by (le)` is the usual error: `histogram_quantile` cannot find the bucket boundaries, and
you get `NaN` or nothing.

Why the mean is not enough, concretely: 99 requests at 10ms and one at 10 seconds averages to
**110ms**, which looks healthy. The p99 is 10 seconds. One user in a hundred is waiting ten seconds
and the average cannot show it.

## 6. The queries you will actually use

```promql
# --- Error rate as a RATIO, which is what an SLO is written against ---
# The denominator excludes nothing: a 4xx is a successful response to a bad
# request and belongs in the total, not the numerator.
sum(rate(http_requests_total{status_code=~"5.."}[5m]))
  / sum(rate(http_requests_total[5m]))

# Guard against 0/0 when there is no traffic — without this an idle service
# reports NaN and an alert on it never evaluates cleanly.
(sum(rate(http_requests_total{status_code=~"5.."}[5m])) or vector(0))
  / clamp_min(sum(rate(http_requests_total[5m])), 1)

# --- Apdex-style: fraction of requests under 300ms ---
sum(rate(http_request_duration_seconds_bucket{le="0.3"}[5m]))
  / sum(rate(http_request_duration_seconds_count[5m]))

# --- Is the target up? 1 or 0, synthesised by Prometheus itself ---
up{job="nestjs-open-form"}

# --- How long has the process been running (restart detection) ---
time() - process_start_time_seconds

# --- Week-on-week comparison ---
sum(rate(http_requests_total[5m]))
  / sum(rate(http_requests_total[5m] offset 1w))

# --- Predict disk exhaustion: linear extrapolation 4 hours out ---
predict_linear(node_filesystem_avail_bytes[6h], 4 * 3600) < 0

# --- Did a counter reset in the last hour (i.e. did it restart)? ---
resets(process_cpu_seconds_total[1h]) > 0
```

### Vector matching

When two instant vectors are combined, Prometheus matches series by their **full label set**. If the
sides differ, you must say how:

```promql
# Pool utilisation: both sides share job/instance, so this matches one-to-one
db_pool_connections_in_use / db_pool_connections_max

# Sides with different labels: ignore the mismatched ones
rate(http_requests_total[5m]) / ignoring(status_code) group_left sum by (route) (...)

# Join a version from an info metric onto an unrelated metric.
# group_left means "many on the left, one on the right".
sum by (route) (rate(http_requests_total[5m]))
  * on () group_left(version) nodejs_version_info
```

An unqualified binary operation between vectors with non-identical labels returns **empty**, not an
error. That is the silent failure to watch for: your panel is blank, nothing is wrong with the data,
and the fix is an `on()` or `ignoring()` clause.

## 7. The five mistakes

**1. `rate()` on a gauge.**

```promql
rate(nodejs_heap_size_used_bytes[5m])     # meaningless
deriv(nodejs_heap_size_used_bytes[5m])    # per-second change of a gauge
delta(nodejs_heap_size_used_bytes[5m])    # absolute change over the window
```

`rate` treats every decrease as a counter reset. A gauge decreasing is normal, so the output is
fiction. Nothing warns you.

**2. Averaging percentiles.**

```promql
avg(http_request_duration_seconds{quantile="0.99"})   # mathematically void
```

Covered in chapter 03 §5. Aggregate buckets, then compute the quantile — never the reverse.

**3. A rate window shorter than 4 scrape intervals.** Empty graphs, alerts that quietly stop
evaluating. See §3.

**4. `rate(sum(...))`.** See §4.

**5. Assuming absent means zero.** A metric with no samples returns empty, and empty propagates:
`sum(rate(missing_metric[5m])) > 0` is never true, so an alert built on a metric your app stopped
emitting will never fire. Defend explicitly:

```promql
# `absent()` returns 1 when the selector matches nothing — alert on this too
absent(up{job="nestjs-open-form"})

# `or vector(0)` substitutes a zero so arithmetic still works
(sum(rate(http_requests_total{status_code=~"5.."}[5m])) or vector(0))
```

Alerting on the *absence* of a signal is the one thing a monitoring system cannot do for you by
default, and it is how a broken exporter goes unnoticed for a month.

## 8. Recording rules

When a query is slow or repeated across many panels, precompute it. Prometheus evaluates the
expression every `evaluation_interval` and stores the result as a new series.

```yaml
# prometheus/rules/recording.yml
groups:
  # Rules in one group run sequentially, in order, so a later rule may use an
  # earlier rule's output. Separate groups run independently.
  - name: open-form-http
    interval: 15s
    rules:
      # Naming convention: level:metric:operations — the aggregation level,
      # the source metric, then what was done to it. Following it is how
      # someone later knows this series is derived and not scraped.
      - record: job:http_requests:rate5m
        expr: sum by (job) (rate(http_requests_total[5m]))

      - record: job_route:http_request_duration_seconds:p95
        expr: histogram_quantile(0.95, sum by (le, job, route) (rate(http_request_duration_seconds_bucket[5m])))
```

Use them when a dashboard panel takes seconds to load, when the same subexpression appears in five
places, or when an alert needs a long window that would otherwise be evaluated repeatedly. Do not
pre-record everything: each rule is a new series written every interval, forever, and most queries
are fast enough.

## Verify

Run each of these. Every one should return `"success"` — a parse error returns `"error"` with the
position of the problem, which is the fastest way to learn the syntax.

```bash
# 1. An instant vector against real data
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=nodejs_heap_size_used_bytes' | jq -r '.data.result[0].value[1]'
# expected: a number in bytes, around 5-6e7

# 2. A range vector rejected by a range query — read the error, it is instructive
curl -sG localhost:9000/api/v1/query_range --data-urlencode 'query=up[5m]' \
  --data-urlencode 'start=2026-11-24T00:00:00Z' --data-urlencode 'end=2026-11-24T00:05:00Z' --data-urlencode 'step=15s' | jq -r '.error'
# expected: invalid expression type "range vector" for range query...

# 3. rate() over a real counter
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=rate(process_cpu_seconds_total[5m])' | jq -r '.status'
# expected: success

# 4. A query against a metric that does not exist yet — parses, returns nothing
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=sum(rate(http_requests_total[5m]))' | jq -c '{status, result: .data.result}'
# expected: {"status":"success","result":[]} — empty is not an error, and §7.5 is why that matters

# 5. A genuine parse error, for comparison
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=sum(rate(up))' | jq -r '.error'
# expected: expected type range vector in call to function "rate", got instant vector

# 6. How many series exist in total. Requires the `prometheus` self-scrape job
#    from chapter 02 §5 — without it this returns null, because Prometheus does
#    not monitor itself unless you tell it to
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=prometheus_tsdb_head_series' | jq -r '.data.result[0].value[1]'
# expected: a few hundred; note it now, and compare after chapter 05
```

Step 4 is the important one. An empty result and a broken query look identical in Grafana, and
knowing that difference is most of PromQL debugging.

## If you skip this

You will copy expressions from blog posts into Grafana and they will mostly work, which is worse
than if they failed. `rate()` on a gauge draws a convincing line. An unmatched vector operation
leaves a blank panel you will assume means "no traffic". And the first time an alert does not fire
during a real outage, it will be because the metric was absent and empty propagated through the
comparison — a thing you cannot debug without §7.5.

---

Previous: [03 — Metric types & exposition format](./03-metric-types.md) · Next: [05 — Instrumenting NestJS](./05-instrumenting-nestjs.md)
