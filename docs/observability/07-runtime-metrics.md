# 07 — Runtime metrics: what you already had

## Why

One line in `prometheus.service.ts` produced 27 metrics:

```ts
client.collectDefaultMetrics({ register: this.registry });
```

Most of them are noise, four are genuinely important, and one of those four is the best single
indicator of Node application health that exists. This chapter sorts them, so your dashboard in
chapter 10 shows the four and ignores the rest.

## 1. The full inventory

Everything `prom-client` registers, grouped. All values below are real, from this process.

### Process-level — from the OS

| Metric | Type | Worth watching |
|---|---|---|
| `process_cpu_user_seconds_total` | counter | Via `rate()` |
| `process_cpu_system_seconds_total` | counter | Rarely |
| `process_cpu_seconds_total` | counter | **Yes** |
| `process_start_time_seconds` | gauge | **Yes** — restart detection |
| `process_resident_memory_bytes` | gauge | **Yes** |

### Event loop

| Metric | Type | Worth watching |
|---|---|---|
| `nodejs_eventloop_lag_seconds` | gauge | No — instantaneous, noisy |
| `nodejs_eventloop_lag_min_seconds` | gauge | No |
| `nodejs_eventloop_lag_max_seconds` | gauge | Occasionally |
| `nodejs_eventloop_lag_mean_seconds` | gauge | No — hides the tail |
| `nodejs_eventloop_lag_stddev_seconds` | gauge | No |
| `nodejs_eventloop_lag_p50_seconds` | gauge | No |
| `nodejs_eventloop_lag_p90_seconds` | gauge | Occasionally |
| `nodejs_eventloop_lag_p99_seconds` | gauge | **Yes — the one** |

### Handles and resources

| Metric | Type | Worth watching |
|---|---|---|
| `nodejs_active_resources` | gauge | No |
| `nodejs_active_resources_total` | gauge | No |
| `nodejs_active_handles` | gauge | **Yes** — by `type` |
| `nodejs_active_handles_total` | gauge | Yes |
| `nodejs_active_requests` | gauge | No |
| `nodejs_active_requests_total` | gauge | No |

### Memory

| Metric | Type | Worth watching |
|---|---|---|
| `nodejs_heap_size_total_bytes` | gauge | Yes |
| `nodejs_heap_size_used_bytes` | gauge | **Yes** |
| `nodejs_external_memory_bytes` | gauge | Occasionally |
| `nodejs_heap_space_size_total_bytes` | gauge | No — per V8 space, 6 series |
| `nodejs_heap_space_size_used_bytes` | gauge | No — 6 series |
| `nodejs_heap_space_size_available_bytes` | gauge | No — 6 series |

### Other

| Metric | Type | Worth watching |
|---|---|---|
| `nodejs_version_info` | gauge | Yes — as a join target |
| `nodejs_gc_duration_seconds` | histogram | Yes — by `kind` |

Of 173 output lines, the three `heap_space_*` metrics account for roughly 18 series on their own —
one per V8 memory space, per metric. They are useful when you are debugging V8 itself and never
otherwise. They are the first candidate for `metric_relabel_configs` if you ever need to cut
cardinality (chapter 02 §5).

## 2. Event loop lag — the one that matters

```
nodejs_eventloop_lag_p99_seconds{app="open-form"} 0.011165695
```

11ms on an idle process. Understand what it measures and you understand Node's failure mode.

Node runs your JavaScript on one thread. The event loop processes callbacks in order. "Lag" is how
long a callback scheduled to run immediately actually waited. If something occupies the thread for
200ms, every other pending callback — including every in-flight HTTP response — waits those 200ms
behind it.

This makes lag the **cause** behind a whole class of latency that no other metric explains:

- Latency rises across every endpoint simultaneously, including ones that do no I/O.
- CPU may look moderate. One blocked thread does not saturate a multi-core box.
- The database is fine. Postgres metrics are clean. Query durations are unchanged.
- Memory is stable.

Everything looks healthy and everything is slow. Lag is the metric that names it.

### What moves it in this codebase

- **`JSON.parse` / `JSON.stringify` on large bodies.** `main.ts` allows 256 KiB; a form schema or
  submission near that size is a synchronous parse on the request path.
- **`csv-export.service.ts`.** It streams, which is the right design, but string assembly and any
  synchronous transform per row still happens on the loop. A 50,000-row export is 50,000 small
  blocking slices.
- **Argon2id.** `password.helper.ts` hashes on registration and login. Argon2 is *designed* to be
  expensive. The `argon2` native binding runs in libuv's threadpool and so does not block the loop —
  but the default threadpool is 4 threads, so five concurrent logins queue, and `UV_THREADPOOL_SIZE`
  becomes a tuning knob. Worth knowing before you conclude the lag is elsewhere.
- **Answer validation.** `answer-validator.service.ts` walks every field of every submission
  synchronously. Bounded by schema size, which `form-limits.ts` constrains — fine today, and the
  first thing to check if those limits are ever raised.

```promql
# The alert. 100ms sustained means requests are queueing behind your own code.
nodejs_eventloop_lag_p99_seconds > 0.1

# Correlate with latency: if both rise together, the cause is in-process, not
# the database. This single pair of lines resolves most "everything is slow"
# incidents.
nodejs_eventloop_lag_p99_seconds
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))
```

> Use the **p99**, not the mean. Blocking is bursty by nature — a 500ms block every ten seconds
> averages to 50ms and is invisible in the mean while being clearly visible, and clearly wrong, in
> the p99. The mean series exists to be ignored.

## 3. Memory: three numbers that mean different things

```
nodejs_heap_size_used_bytes{app="open-form"}   58403984   # ~56 MiB
process_resident_memory_bytes{app="open-form"}            # always larger
nodejs_external_memory_bytes{app="open-form"}
```

| Metric | Measures | Leak signature |
|---|---|---|
| `nodejs_heap_size_used_bytes` | JS objects V8 is tracking | Sawtooth rising — each GC recovers less than the last |
| `process_resident_memory_bytes` | Everything the OS has given the process: heap, native, buffers, code | Rises while heap is flat → the leak is native |
| `nodejs_external_memory_bytes` | Buffers and typed arrays outside the heap | Rises → unreleased Buffers, often a stream never closed |

Reading them:

- **Heap used rising, never falling, across GCs** is a JavaScript leak. Something is retained — a
  cache without eviction, a growing array, listeners added per request and never removed.
- **RSS rising while heap is flat** means native memory. In this app the candidates are the `pg`
  driver, `argon2`, and Buffers from CSV export.
- **A sawtooth is healthy.** Climbing then dropping sharply is GC doing its job. Do not alert on the
  peaks.

The single most common false alarm in Node monitoring: memory sitting at 85% of the container limit
and staying there. V8 does not collect eagerly — it collects when it needs to. High and stable is
normal. **Alert on the trend over hours, never on the level.**

```promql
# Did the heap grow over the last six hours, ignoring sawtooth?
deriv(nodejs_heap_size_used_bytes[6h]) > 0

# `deriv`, not `rate` — this is a gauge. Chapter 04 §7.1.
```

## 4. Handles — the socket-leak detector

```
nodejs_active_handles{type="WriteStream",app="open-form"} 2
nodejs_active_handles{type="Server",app="open-form"} 1
nodejs_active_handles{type="Socket",app="open-form"} 1
```

A libuv handle is anything holding the event loop open: a listening server, an open socket, a timer,
a file-watcher. The `type` label is bounded — it is a C++ class name, a handful of values.

What it catches: a `Socket` count that climbs monotonically means connections are not being closed.
Usual causes are an HTTP client created per request rather than reused, or a connection pool that
grows without an upper bound. Growth here precedes file-descriptor exhaustion, which presents as
`EMFILE` and total failure to accept connections — a hard outage that this gauge predicts hours in
advance.

The two `WriteStream` handles are stdout and stderr. The `Server` is your HTTP listener.

## 5. Garbage collection

```
nodejs_gc_duration_seconds_bucket{le="0.001",app="open-form",kind="incremental"} 1
nodejs_gc_duration_seconds_sum{app="open-form",kind="incremental"} 0.012695292115211487
nodejs_gc_duration_seconds_count{app="open-form",kind="incremental"} 3
```

A histogram labelled by `kind`: `minor`, `major`, `incremental`, `weakcb`. GC pauses block the event
loop, so this is a direct contributor to the lag in §2.

```promql
# Fraction of wall-clock time spent in GC. Above ~0.05 the process is thrashing
# — it is spending more than 5% of its life collecting, and the usual cause is a
# heap too small for the allocation rate.
sum(rate(nodejs_gc_duration_seconds_sum[5m]))

# Major collections per second. These are the long ones.
rate(nodejs_gc_duration_seconds_count{kind="major"}[5m])
```

Frequent `major` collections with a flat heap means allocation churn — a lot of short-lived objects
— rather than a leak. The fix is allocating less, not more heap.

## 6. The four panels worth having

Out of 27 metrics, this is the runtime section of chapter 10's dashboard:

```promql
# 1. Event loop lag p99 — the headline. Thresholds at 0.05 (amber), 0.1 (red)
nodejs_eventloop_lag_p99_seconds

# 2. Memory: heap used against RSS on one axis, so a native leak is visible as
#    a widening gap rather than needing two panels to compare
nodejs_heap_size_used_bytes
process_resident_memory_bytes

# 3. CPU utilisation as a fraction of one core. Above 1.0 means more than one
#    core's worth, which for a single-threaded process means the threadpool and
#    GC threads are busy too
rate(process_cpu_seconds_total[5m])

# 4. Uptime, as a restart detector. A sawtooth here against an unchanged deploy
#    is a crash loop, and nothing else on the dashboard will say so
time() - process_start_time_seconds
```

Panel 4 earns its place more often than it should. A process that OOMs and is restarted by Docker
every few minutes looks almost healthy in every other panel — the gaps are short and the metrics
reset to sensible values. Uptime is the only line that makes it obvious.

## Verify

```bash
# 1. Current event loop lag. Note the idle baseline so you recognise abnormal
curl -s localhost:3000/api/v1/metrics | grep '^nodejs_eventloop_lag_p99_seconds'
# expected: under 0.02 on an idle dev process

# 2. Make it move. 2e8 iterations of synchronous work blocks the loop for
#    roughly a second — enough to see, not enough to trip anything
node -e 'const t=Date.now(); let x=0; for(let i=0;i<2e8;i++) x+=i; console.log("blocked", Date.now()-t, "ms")'
# This blocks a separate process, so to see it in YOUR app you need the loop
# blocked inside it — request a large CSV export, or temporarily add a
# synchronous loop to a handler. The point is to watch p99 move and come back

# 3. The three memory numbers, side by side
curl -s localhost:3000/api/v1/metrics | grep -E '^(nodejs_heap_size_used_bytes|process_resident_memory_bytes|nodejs_external_memory_bytes)'
# expected: RSS comfortably larger than heap used. If heap exceeds RSS, read it
#           again — one of them is not the metric you think it is

# 4. Handle types currently open
curl -s localhost:3000/api/v1/metrics | grep '^nodejs_active_handles{'
# expected: WriteStream 2 (stdout/stderr), Server 1, a small number of Sockets

# 5. Watch sockets under load — they should return to baseline
for i in $(seq 1 30); do curl -s -o /dev/null localhost:3000/health/live & done; wait
sleep 2
curl -s localhost:3000/api/v1/metrics | grep 'nodejs_active_handles{type="Socket"'
# expected: back to roughly the §4 baseline. Permanently higher is a leak

# 6. Uptime, in seconds
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=time() - process_start_time_seconds' | jq -r '.data.result[0].value[1]'
# expected: seconds since your last restart

# 7. Confirm how much of your series budget the noisy metrics use
curl -s localhost:3000/api/v1/metrics | grep -c '^nodejs_heap_space_size'
# expected: ~18 — the first thing to drop if cardinality ever matters
```

Step 2 is the one that builds intuition. Knowing your idle p99 is 11ms is what makes 400ms obviously
wrong at 3am.

## If you skip this

You will dashboard all 27 metrics because they are free, and the four that matter will be lost among
the twenty-three that do not. More specifically, you will miss event loop lag — and the first
incident where every endpoint is slow while CPU, memory and Postgres all look fine will have no
explanation available in your monitoring at all.

---

Previous: [06 — Domain & database metrics](./06-domain-and-db-metrics.md) · Next: [08 — Exporters](./08-exporters.md)
