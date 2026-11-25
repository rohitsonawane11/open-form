# 03 — Metric types and the exposition format

## Why

Your app exposes 27 metrics right now and you did not write any of them. Before adding your own in
chapter 05, read what is already there — the format is small enough to learn in one sitting, and
picking the wrong metric type is a mistake that cannot be fixed by a better query later.

Every output in this chapter is real, taken from `curl localhost:3000/api/v1/metrics` against this
repository.

## 1. The exposition format

It is plain text, one sample per line, three line kinds. Prometheus parses it with no schema, no
registration handshake, and no negotiation.

```
# HELP process_cpu_seconds_total Total user and system CPU time spent in seconds.
# TYPE process_cpu_seconds_total counter
process_cpu_seconds_total{app="open-form"} 7.448241999999999
```

| Line | Meaning |
|---|---|
| `# HELP <name> <text>` | Human description. Grafana shows it in the metric browser; this is the only documentation your future self gets |
| `# TYPE <name> <type>` | One of `counter`, `gauge`, `histogram`, `summary`, `untyped` |
| `<name>{<labels>} <value>` | The sample. Value is a float64; labels are optional |

The `app="open-form"` label on every line is not from `prom-client`'s defaults — it is set
explicitly in `src/modules/prometheus/prometheus.service.ts`:

```ts
this.register.setDefaultLabels({ app: 'open-form' });
```

Default labels are stamped onto every metric in that registry. Use them for things true of the whole
process and nothing else. Note that `job` and `instance` arrive separately, added by Prometheus at
scrape time (chapter 02 §5), so there is no need to duplicate them here.

### Things the format does not do

- **No timestamps.** Prometheus stamps each sample with the scrape time. You *may* emit a
  timestamp, and you almost never should — it breaks staleness handling and makes a scrape look like
  backfilled data.
- **No deletion.** A metric disappears from the output and Prometheus marks the series stale five
  minutes later. Until then, queries still see the last value.
- **No ordering requirement**, but all samples of one metric must be in one contiguous group with
  its `HELP`/`TYPE` ahead of them. `prom-client` handles that for you.
- **Scraping is a render, not a read.** `register.metrics()` builds this entire string on every
  scrape. At 15s intervals that is fine; it is also why a metric with 50,000 series makes the
  endpoint itself slow, and then times out, and then the target goes DOWN. Cardinality again.

## 2. Counter — things that only go up

```
# TYPE process_cpu_seconds_total counter
process_cpu_seconds_total{app="open-form"} 7.448241999999999
```

A counter is monotonically increasing, resets to zero only when the process restarts, and its
absolute value is almost always meaningless. Nobody cares that the process has used 7.45 CPU
seconds. What you care about is the *rate of change*, and PromQL's `rate()` handles the restart
case: it detects any decrease as a counter reset and adds the pre-reset value back, so a deploy
does not show up as a negative spike.

Rules:

- Name it `_total`. This is a convention `prom-client`, Grafana and every exporter rely on.
- **Never** decrement a counter. If a number can go down, it is a gauge.
- Count events, not state. `http_requests_total`, `form_submissions_total`,
  `auth_attempts_total` — all events.
- Never read a counter raw in a dashboard. Always `rate()` or `increase()`.

Use for: requests served, errors, submissions accepted, emails sent, bytes written, retries.

## 3. Gauge — things that go up and down

```
# TYPE nodejs_heap_size_used_bytes gauge
nodejs_heap_size_used_bytes{app="open-form"} 58403984
```

A gauge is a current measurement. Its absolute value *is* the information, and unlike a counter it
can be read directly.

Rules:

- No `_total` suffix. Suffix with the unit: `_bytes`, `_seconds`, `_connections` or nothing.
- Never apply `rate()` to a gauge. The result is arithmetic nonsense — `rate` assumes every decrease
  is a counter reset, so a gauge that dropped from 100 to 10 is read as "it reset and then climbed
  to 10", producing a fictitious positive rate. Chapter 04 §7 revisits this; it is the single most
  common PromQL error.
- A gauge is sampled, not integrated. A spike entirely between two scrapes never existed as far as
  Prometheus is concerned. This is a real limitation: it is why queue depth and in-flight counts
  are best paired with a histogram or a counter of the bad event.

Use for: memory in use, pool connections in use, active sessions, queue depth, temperature,
in-flight requests.

### The info-metric trick

```
# TYPE nodejs_version_info gauge
nodejs_version_info{version="v24.19.0",major="24",minor="19",patch="0",app="open-form"} 1
```

A gauge pinned at `1` whose labels carry the actual payload. The value is meaningless; the labels
are the point. This is the standard idiom for exposing build and version metadata — it lets you join
a version onto other series in a query, so a dashboard can show "error rate by app version" across a
deploy. The convention is an `_info` suffix and a value of 1.

## 4. Histogram — distributions, the one you will get wrong

This is the type that matters most for an API, because latency is a distribution and an average
latency is a lie.

```
# TYPE nodejs_gc_duration_seconds histogram
nodejs_gc_duration_seconds_bucket{le="0.001",app="open-form",kind="incremental"} 1
nodejs_gc_duration_seconds_bucket{le="0.01",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_bucket{le="0.1",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_bucket{le="1",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_bucket{le="2",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_bucket{le="5",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_bucket{le="+Inf",app="open-form",kind="incremental"} 3
nodejs_gc_duration_seconds_sum{app="open-form",kind="incremental"} 0.012695292115211487
nodejs_gc_duration_seconds_count{app="open-form",kind="incremental"} 3
```

One histogram emits **three** things, and all of them are counters:

| Series | Meaning |
|---|---|
| `_bucket{le="X"}` | How many observations were **≤ X**. One series per bucket boundary |
| `_sum` | The sum of all observed values. Divide by `_count` for a mean |
| `_count` | How many observations total. Identical to `_bucket{le="+Inf"}` |

### Buckets are cumulative

This is the fact that trips everyone. `le` means *less than or equal*, and each bucket counts
everything below it, not just its own slice. Read the output above: 1 collection took ≤ 1ms, and 3
took ≤ 10ms. That does not mean 3 took between 1ms and 10ms — it means 3 took ≤ 10ms, of which 1 also
took ≤ 1ms. The slice is the difference. `+Inf` therefore always equals `_count`, and the sequence
is non-decreasing by construction.

Cumulative buckets are what make histograms aggregatable. Buckets from ten replicas can be summed
elementwise and the result is a valid histogram of all ten, which is exactly what you need when the
dashboard says "the service", not "this pod".

### Choosing buckets

The one decision you must make, and it is decided at instrumentation time — you cannot
retroactively re-bucket stored data. The defaults are
`0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10` seconds, which are reasonable for an HTTP
API and poor for anything else.

- Put boundaries **where your SLO is**. If you care whether p95 is under 300ms, you need a boundary
  at or near 0.3, otherwise the estimate is interpolated across a gap and wrong in exactly the place
  you are looking.
- Cover the long tail. Without a high boundary, everything slow lands in `+Inf` and becomes
  invisible — you cannot distinguish 11 seconds from 110.
- Keep the count modest. Every bucket is a series: `buckets x routes x methods`. Twelve buckets
  across 27 routes and 5 methods is already 1,620 series from one metric. Ten to fifteen boundaries
  is the normal range.

### `histogram_quantile` estimates

Percentiles are computed at query time by interpolating **within** the bucket where the quantile
falls, assuming values are uniformly spread inside it. They are therefore estimates, and their
accuracy is entirely a function of bucket placement. If 90% of requests land in the 0.1–0.25 bucket,
your p95 is a guess between 0.1 and 0.25 regardless of how precise the number on the dashboard
looks.

> Native histograms, stable since Prometheus 3.0, replace fixed buckets with exponentially-spaced
> ones chosen automatically, giving accurate quantiles at a fraction of the series count. Support in
> `prom-client` is still behind a flag and the Grafana story is incomplete, so this series uses
> classic histograms. It is the direction to watch.

## 5. Summary — usually the wrong choice

A summary also emits `_sum` and `_count`, but instead of buckets it computes quantiles **in the
process**:

```
http_request_duration_seconds{quantile="0.5"} 0.012
http_request_duration_seconds{quantile="0.9"} 0.087
http_request_duration_seconds{quantile="0.99"} 0.310
```

The appeal is accuracy — these are real quantiles over a sliding window, not interpolated
estimates. The disqualifying problem is this:

**Quantiles cannot be aggregated.** The median of two medians is not the median. There is no
mathematically valid way to combine `quantile="0.99"` from three replicas into the service's p99, and
Prometheus will not stop you from writing `avg(...)` over them — it simply gives you a number that
means nothing. The moment you run more than one instance, every summary-based percentile panel
becomes quietly wrong, and nothing in the UI indicates it.

Secondary problems: quantile computation costs CPU in your request path rather than in Prometheus,
and the window is fixed at instrumentation time.

Use a summary only when you have exactly one instance that will never be scaled, and you need a
precise quantile that bucket interpolation cannot give. In practice: use a histogram. Note that
`_sum`/`_count` from a summary are still perfectly aggregatable, so a summary used purely for its
mean is harmless — but then a counter pair would have done.

## 6. Naming and units

Prometheus has no schema, so convention carries the whole burden.

```
<namespace>_<subsystem>_<name>_<unit>[_total]
```

| Rule | Right | Wrong |
|---|---|---|
| Base units always — seconds, bytes, ratios | `http_request_duration_seconds` | `http_request_duration_ms` |
| Counters end `_total` | `http_requests_total` | `http_requests_count` |
| Unit suffix on everything measurable | `queue_size_bytes` | `queue_size` |
| Plural subject, singular unit | `http_requests_total` | `http_request_total` |
| No label content in the name | `http_requests_total{status_code="500"}` | `http_requests_500_total` |
| Ratios as 0–1, not 0–100 | `cache_hit_ratio` at `0.93` | `cache_hit_percent` at `93` |
| `snake_case`, ASCII, no dots or dashes | `form_submissions_total` | `form.submissions` |

Milliseconds are the tempting mistake, because that is what `Date.now()` arithmetic gives you.
Store seconds. Grafana's unit formatter renders `0.087` as `87 ms` on the panel, and every query
stays conversion-free. Mixed units across metrics is how you end up with a dashboard comparing a
line in milliseconds against a threshold in seconds.

The last rule is the one with teeth: **never encode a label value in the metric name.** Separate
metrics per status code cannot be summed, filtered, or aggregated. One metric with a `status_code`
label can do all three.

## 7. Cardinality arithmetic for this app

Chapter 01 §4 stated the rule; here is the sum for what chapter 05 is about to add.

```
http_requests_total          = methods(5) x routes(27) x status_codes(~6)        =    810
http_request_duration_seconds:
  _bucket                    = methods(5) x routes(27) x buckets(11 + 1 for +Inf) =  1,620
  _sum, _count               = methods(5) x routes(27) x 2                        =    270
http_requests_in_flight       = methods(5) x routes(27)                            =    135
                                                                            total ≈ 2,835
```

Under 3,000 series for complete RED coverage of the whole API. Prometheus will not notice. Compare:

```
add form_id (1,000 forms) to http_requests_total                           = 810,000
```

One label, 285x the data, and no question answered that a SQL query against `submissions` could not
answer better. Chapter 06 makes this decision explicitly for the submission metrics.

In production, watch your own series count. Both of these need the `prometheus` self-scrape job
from [chapter 02 §5](./02-prometheus-setup.md) — Prometheus does not monitor itself by default:

```promql
# Total series in the TSDB
prometheus_tsdb_head_series

# The top offenders by metric name — run this when the number surprises you
topk(10, count by (__name__)({__name__=~".+"}))
```

## Verify

```bash
# 1. Read your own output. 173 lines, 27 metrics — all of them from
#    collectDefaultMetrics(), none of them yours yet
curl -s localhost:3000/api/v1/metrics | grep -c '^# HELP'
# expected: 27

# 2. Find one of each type
curl -s localhost:3000/api/v1/metrics | grep '^# TYPE' | awk '{print $4}' | sort | uniq -c
# expected: counter, gauge and histogram present; summary absent

# 3. Prove +Inf equals _count for a histogram
curl -s localhost:3000/api/v1/metrics | grep 'nodejs_gc_duration_seconds' | grep -E '\+Inf|_count'
# expected: for each `kind`, the +Inf bucket and the _count have the same value

# 4. Prove buckets are cumulative — values must never decrease as le increases
curl -s localhost:3000/api/v1/metrics | grep 'nodejs_gc_duration_seconds_bucket' | grep 'kind="major"'
# expected: a non-decreasing sequence

# 5. Confirm the default label is on every sample
curl -s localhost:3000/api/v1/metrics | grep -v '^#' | grep -cv 'app="open-form"'
# expected: 0

# 6. Prometheus agrees on the types it ingested
curl -sG localhost:9000/api/v1/metadata --data-urlencode 'metric=process_cpu_seconds_total' | jq
# expected: {"type":"counter", "help":"Total user and system CPU time spent in seconds.", ...}
```

Step 4 is worth running once. Seeing the sequence with your own eyes is what makes `le` stop being
confusing.

## If you skip this

You will reach for a gauge when you need a counter — "current error count" rather than
`errors_total` — and then discover there is no query that recovers a rate from it. Or you will pick
a summary because its output looks more precise, and every latency panel will be silently wrong the
day you run two instances. You will also store milliseconds, and spend the rest of the series
dividing by 1000 in every query and threshold.

---

Previous: [02 — Prometheus setup](./02-prometheus-setup.md) · Next: [04 — PromQL](./04-promql.md)
