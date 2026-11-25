# Load testing with k6

> A companion to the observability series. The dashboard tells you what the API *is* doing; this
> tells you what it *can* do, and — more usefully — what stops it.
>
> Every number here was measured on this repository. The method matters more than the figures: a
> laptop's absolute throughput does not transfer to a server, but where the knee sits and what causes
> it does.

## Why

"How much load can it hold" is not answerable without first removing the things that would answer it
for you. On this codebase there were two, and either one alone would have made the whole exercise
meaningless.

It also has a second purpose. A load test is the only way to see your own instrumentation under
stress — whether the dashboard's panels actually move, whether the metrics agree with the client, and
whether the thing you assumed was the bottleneck is.

It was not. That is the main finding.

## 1. The two preconditions

### The rate limiter caps you at 1.67 req/s

`src/common/throttling/throttling.module.ts` registers a `default` throttler keyed on IP, and `.env`
sets `THROTTLE_LIMIT=100` with `THROTTLE_TTL_SECONDS=60`. A load test runs from **one** IP. So
without intervention every scenario converges on 100 requests per minute — 1.67/s — and everything
after that is a 429.

That failure is dangerous because it is *plausible*: a flat throughput line with rising errors is
exactly what a real capacity wall looks like.

```bash
# loadtest/run-api.sh
  THROTTLE_LIMIT=1000000 \
  SUBMISSION_THROTTLE_LIMIT=1000000 \
  FORM_SUBMISSION_CEILING=100000000 \
```

> **Three limits cannot be lifted this way.** The `auth` (10 per 60s), `forgotPassword`,
> `resetPassword` and `resendVerification` throttlers are **hardcoded** in the module, not read from
> config. So `POST /auth/login` cannot be load tested without a source change. The suite works around
> it by logging in exactly once, in `setup()`, and reusing the token — which is also what a real
> client does.

### Development mode measures the dev toolchain

`NODE_ENV=development` means ts-node and a `pino-pretty` worker-thread transport. `run-api.sh` builds
and runs `node dist/main` with `NODE_ENV=production`, and sets `LOG_LEVEL=warn` — at a thousand
requests a second, a log line per request is its own bottleneck and would be charged to the
application.

## 2. k6, and the concepts that matter

`brew install k6`. Tests are JavaScript; k6 itself is Go, which is why one process can drive tens of
thousands of requests per second.

### Virtual users, not requests per second

k6's `vus` are concurrent clients, each looping: send a request, wait for the response, send the
next. This is a **closed model**, and its central consequence is worth internalising:

> In a closed model you cannot ask for a request rate. Throughput is an *output*: `RPS = VUs ÷
> latency`. If the server slows down, your VUs send fewer requests — so load never exceeds what the
> server can absorb, and you measure capacity rather than collapse.

That is usually what you want. An **open model** (k6's `constant-arrival-rate` executor) injects a
fixed rate regardless of whether the server keeps up, and is the right choice when you are testing
what happens *past* the limit — queue growth, timeouts, cascading failure. Start closed.

### Stages, and why they hold

```js
// loadtest/lib/api.js
export const rampStages = (peak) => [
  { duration: '20s', target: Math.round(peak * 0.05) },
  { duration: '40s', target: Math.round(peak * 0.05) },   // hold
  { duration: '20s', target: Math.round(peak * 0.25) },
  { duration: '40s', target: Math.round(peak * 0.25) },   // hold
  // …to peak, then down
];
```

The holds are the point. A continuous ramp tells you where it broke; the plateaus tell you whether it
was ever *stable* at a level — which is the only number you can promise anyone.

### Thresholds make it a test

```js
thresholds: {
  http_req_failed:   ['rate<0.01'],
  http_req_duration: ['p(95)<500', 'p(99)<1000'],
}
```

k6 exits non-zero when a threshold is breached, so "how much load can it hold" gets a definition
instead of a vibe, and the suite can run in CI. These are deliberately **not** tuned to pass: a ramp
whose peak exceeds capacity *should* fail, and the failure is the finding.

Checks are different from thresholds: `check()` asserts on a response and records a pass rate, but a
failing check does **not** fail the run unless a `checks` threshold says so. Both scripts here set
one.

### setup / teardown

`setup()` runs once before any VU starts, and its return value is passed to every VU. The suite uses
it to register a user, log in, create a form, give it a field, and publish it — four calls, because a
form with an empty schema is rejected at publish with "Add at least one field to publish", and each
mutation carries an `expectedDraftRevision` that increments on every write.

## 3. What was measured

Production build, `extra.max: 30`, 200 VU peak for reads and 100 for writes, ramped over 4m20s.
MacBook, 10 cores / 16 GB, with k6, the API and Postgres sharing the machine.

The suite was run twice: once with `THROTTLE_TTL_SECONDS=60` (the `.env` value) and once with `1`.
§6 explains why that variable turned out to matter more than anything else here. **The TTL=1 column is
the real result**; the TTL=60 column is kept because the comparison is the finding.

| Scenario | Throttler in path | TTL=60 | **TTL=1** | p95 (TTL=1) |
|---|---|---|---|---|
| `GET /health/live` | **none** — `skipIf: isHealth` | 25,651/s | 23,841/s | 9.0 ms |
| `GET /public/forms/:slug` | `default` (env TTL) | 1,356/s | **5,710/s** | 34.7 ms |
| `GET /forms` (authenticated) | `default` (env TTL) | 1,277/s | **3,906/s** | 47.9 ms |
| `POST .../submissions` | `submission` (**TTL hardcoded 60s**) | 527/s | 486/s | 294.5 ms |

8.8 million requests across the TTL=1 suite, **zero failures**, every threshold passed. Latency
improved as much as throughput: the public read's p95 went from 164 ms to 34.7 ms.

### The three arms are a controlled experiment

This table is more useful than a plain capacity list, because the middle column changes one variable
and the three groups respond exactly as the mechanism in §6 predicts:

- **`/health/live` is the control.** It carries `skipIf: isHealth`, so no throttler ever runs for it.
  Changing the TTL did nothing (the 7% drift is run-to-run noise). If the TTL change had sped this up
  too, the explanation would have been something global and the throttler theory would be dead.
- **Both reads go through the `default` throttler**, whose TTL *is* env-driven. Both got 3–4× faster.
- **The write goes through the `submission` throttler**, and
  `src/common/throttling/throttling.module.ts:142` hardcodes `ttl: seconds(60)` — the env variable
  does not reach it. So the write path kept the pathological 60-second hit array, and its throughput
  did not move (527 → 486/s).

One variable, three groups, three different outcomes, all predicted. **The write figure is therefore
still throttler-bound and remains a floor** — measuring it properly needs that hardcoded TTL changed.

### Where the load actually landed

Sampled during the TTL=1 runs:

| Scenario | node CPU | Postgres CPU | Loop lag p99 | Reading |
|---|---|---|---|---|
| health | 108–129% | ~0% | 0.012–0.019 s | Node CPU-bound, DB untouched |
| public read | 107–113% | 43–141% | 0.010–0.016 s | Both working; Node still the tighter one |
| auth read | 107–115% | 68–**162%** | 0.012–0.017 s | Postgres now a real participant |
| write | **48–62%** | 25–32% | ~0.011 s | **Neither saturated** |

Two things changed once the throttler stopped dominating. Postgres went from a bystander at 45% to
doing 1.6 cores of real work on the authenticated read — the queries were always there, the app just
could not issue them fast enough. And event-loop lag went *down* (0.015 s against the earlier
0.032 s) while serving three times the traffic, which is what a loop looks like when you take useless
work off it.

The write row is the interesting one: 486/s at p95 294 ms with **both** processes near half idle. Low
CPU plus high latency is the signature of waiting, not computing. The in-memory form ceiling
(`form-ceiling.service.ts` uses a `Map`, not a `COUNT`) and the index on `submissions.form_id` rule
out the obvious application causes, which leaves transaction commit — and Docker Desktop's
virtualised storage makes `fsync` expensive. That is a well-supported inference from the CPU
evidence rather than a measured fact; confirming it means looking at `pg_stat_database.blk_write_time`
with `track_io_timing` enabled.

## 4. Reading a knee

Server-side request rate, sampled during the authenticated read ramp:

```
  t= 40s  pg_conn=11  server_rps=1750     <- VU target 10
  t= 80s  pg_conn=11  server_rps=1049     <- VU target 50
  t=140s  pg_conn=11  server_rps=1230     <- VU target 100
  t=200s  pg_conn=11  server_rps=1208     <- VU target 200
  t=240s  pg_conn=11  server_rps=1198
```

Throughput is **flat from the second stage onward while the VU count goes up twentyfold**. That is
the knee, and it is the signature of saturation: past this point extra concurrency becomes latency,
not work. Latency confirms it — the fastest request in the run took 416µs and p95 at peak was 167ms,
a 400× spread produced purely by queueing.

The capacity number is the last plateau where p95 is flat, **not** the point where errors appear. By
the time you see errors you are long past it.

## 5. Finding the cause — and being wrong

Before measuring, the prediction was written down: *the database pool is the ceiling.*
`src/database/data-source.options.ts` configured no pool size, so `node-postgres` applied its default
of **10** connections for the entire process. Sampling Postgres during the run appeared to confirm it:

```bash
docker exec openform-postgres psql -U openform -d openform -tA \
  -c "select count(*) from pg_stat_activity where datname='openform'"
# 11, pinned, for the entire run (10 pool + the counting session itself)
```

Connections pegged at exactly the configured maximum while the client pushed harder. Compelling — and
wrong. Raising the pool to 30 and re-running the **identical** ramp:

| Pool max | Throughput | p95 | Postgres connections |
|---|---|---|---|
| 10 (default) | 1,277/s | 167.5 ms | 11 |
| 30 | 1,265/s | 169.0 ms | 31 |

Three times the pool, **no change in throughput** — a 0.9% difference, which is noise. The pool
genuinely grew, so the change took effect; it just was not the constraint.

> This is the most useful thing in the document. A metric sitting exactly at its configured limit
> looks like a cause and is only ever a *correlation*. "Saturated" and "limiting" are different
> claims, and the experiment that separates them is cheap: change the limit, re-run, compare. Had I
> stopped at the plateau, the writeup would have confidently named the wrong bottleneck — and the
> "fix" would have shipped 20 extra idle Postgres backends for nothing.

### So what was it?

Sampling CPU at a constant 200 VUs against the public read:

```
  node=119%  k6=13%  postgres=58%  loop_lag_p99=0.024s
  node=116%  k6=11%  postgres=54%  loop_lag_p99=0.025s
  node=118%  k6=12%  postgres=43%  loop_lag_p99=0.026s
  node=113%  k6=11%  postgres=39%  loop_lag_p99=0.032s
```

- **node ~118%** — Node runs JavaScript on one thread, so ~100% is the hard ceiling for JS work; the
  extra is the libuv threadpool and GC. The process is **CPU-saturated**.
- **postgres ~45%** — busy, nowhere near its limit.
- **k6 ~12%** — the client is not the bottleneck, which had to be ruled out since everything shares
  one machine.
- **event-loop lag 0.024→0.032s**, against an idle baseline of 0.011s — rising, and the direct
  signature of a loop that cannot keep up.

Two further comparisons locate the cost precisely:

- `/health/live` served **25,651/s** — the same process, same Node, same k6. HTTP handling is not the
  problem.
- The authenticated read (1,277/s) is only **6% slower** than the unauthenticated one (1,356/s), so
  `JwtAuthGuard` and its HMAC verification are not the problem either.

At this point the remaining suspects were the per-request work between route and response: TypeORM
query building and hydration, the mapper, `class-transformer`, the envelope. That was a guess, and
§6 replaces it with a measurement — which named something else entirely.

## 6. The profile, and the bottleneck being the test harness

Guessing stopped here. `node --cpu-prof dist/main`, 100 VUs for 40 seconds against the public read,
`SIGINT` to flush, then aggregate self-time by function:

```
  36.0%  (idle)                        (native)
  23.5%  pruneExpiredHits              @nestjs/throttler/dist/throttler.service.js
  14.5%  increment                     @nestjs/throttler/dist/throttler.service.js
   6.1%  (garbage collector)           (native)
   0.5%  toHextets                     @nestjs/throttler/dist/ip.js
   0.3%  addFields                     typeorm
   0.3%  transformColumns              typeorm
   0.2%  normalizeIp                   @nestjs/throttler/dist/ip.js
```

**The rate limiter was 38% of total process CPU — around 59% of all non-idle CPU.** TypeORM, the
thing everyone suspects, is under 1%. And the cause is the precondition in §1.

`@nestjs/throttler`'s in-memory storage keeps one timestamp per hit per key and calls
`pruneExpiredHits()` on **every request**, scanning the array. With `THROTTLE_LIMIT=1000000` nothing
is ever rejected, so the array grows to however many requests fit inside the TTL — at ~2,900 rps with
a 60-second window, roughly **174,000 entries scanned per request**. The cost rises with throughput,
so the harder you push the slower each request gets: a self-inflicted quadratic.

Shrinking the window is the fix, and it is worth 3–4×:

| `THROTTLE_LIMIT` | `THROTTLE_TTL_SECONDS` | Public read throughput |
|---|---|---|
| 1,000,000 | 60 | 2,181/s |
| 1,000,000 | **1** | **6,556/s** |

Same build, same database, same pool, same script. One variable.

The full suite re-run confirmed it at ramp scale, and §3's three-arm table is the stronger version of
this evidence: the one endpoint that skips the throttler did not change, both endpoints on the
env-driven throttler gained 3–4×, and the one endpoint whose throttler hardcodes its TTL gained
nothing.

### What this actually means

Three things, in order of how much they should change your behaviour:

1. **The TTL=60 numbers were a floor**, understated 3–4× on reads. They have been re-measured; §3
   carries both columns. The write figure is *still* a floor, because the `submission` throttler
   hardcodes its 60-second TTL and no env variable reaches it.
2. **The way I lifted the rate limit was wrong.** `THROTTLE_LIMIT=1000000` looks like "turn the
   limiter off" and is really "make the limiter do maximal work on every request". Raising a limit is
   not the same as removing a check, and in this implementation it is close to the opposite.
3. **Even at TTL=1 the limiter is still the largest single cost**, since the array still holds a
   second of traffic. Getting the application's true ceiling means taking the guard out of the path
   entirely, which no environment variable can do — and deliberately so, since an env-gated bypass of
   an abuse control is a liability to ship for the sake of a benchmark.

> There is a production lesson here independent of load testing: this limiter is **O(hits in window)
> per request** with in-memory storage. At the real setting (100 per 60s) the array is capped at 100
> and the cost is trivial. But the same code path backs the `submission` throttler, and PRD §8 already
> notes that shared limiting via Redis is required before horizontal scaling — this is a second,
> independent reason to make that move, and a reason to be wary of ever raising a limit far.

### The honest conclusion

- `/health/live` at 25,651/s shows HTTP handling is not the problem.
- The pool is not the problem — proved by changing it.
- The JWT guard is ~6%.
- At the settings used, **the rate limiter was the problem**, and it was there because of how the
  test was set up.
- The application's real ceiling for a one-query read is **somewhere above 6,556/s** and was not
  measured. Finding it needs the guard bypassed in a throwaway build, then a fresh profile.

Which is the actual moral of the exercise: a load test measures the whole arrangement — application,
configuration, and the things you changed to make testing possible. The profile is what tells you
which of those you are looking at.

## 7. Cross-checking the instrumentation

A load test is also a test of your metrics. Two checks worth running every time:

```promql
# Does the server agree with the client? k6 counted 333,841 requests on the read
# ramp; this should rise by the same amount over the same window.
increase(http_requests_total[5m])
```

A gap means either the middleware is missing requests or they never arrived — and both are worth
knowing before you trust a dashboard.

**This run had a gap, and it is unresolved.** Totals after the API restart, read straight from
`/api/v1/metrics` (Prometheus agreed exactly, so it is not scrape lag):

| | k6 counted | server counted | |
|---|---|---|---|
| POST submissions (201) | 137,527 | 137,527 | **exact** |
| GET reads (200) | 821,545 | 786,553 | **-34,992 (-4.3%)** |

The writes reconciling to the request is the useful clue: it rules out the middleware being broken in
general, and points at the high-concurrency GET path specifically. Candidates, none yet confirmed:
requests k6 counts as sent but abandons during the 20s ramp-down to zero VUs; or responses whose
`close` fires in a way the `recorded` guard in `metrics.middleware.ts` handles differently under
saturation.

Resolving it needs a controlled run — a fixed iteration count with no ramp-down, comparing both
counters — which is the obvious next experiment. It is recorded here rather than smoothed over
because a 4% blind spot in request counting is exactly the kind of thing that quietly makes an SLO
wrong, and "the dashboard looked fine" is how it survives.

```promql
# Is the loop blocked, or waiting on I/O? These look identical from the client
# and need opposite responses.
nodejs_eventloop_lag_p99_seconds
```

This run is what turned chapter 07's claim about event-loop lag from an assertion into evidence: lag
tracked CPU saturation while Postgres stayed idle, which is precisely the case the panel exists for.

> **`/health/live` does not appear on the dashboard.** It is in the metrics middleware's
> `EXCLUDED_PREFIXES` (chapter 05 §3), which is correct — but it does mean the 25,651/s calibration
> run is invisible there. Watch it in k6's output.

## 8. What to fix, in order

Driven by the measurements rather than by instinct:

1. **Make the `submission` throttler's TTL configurable** (`throttling.module.ts:142`), then
   re-measure the write path. It is the one scenario still dominated by the test harness, and it is
   a one-line change — the `default` throttler already reads its TTL from config, so this is an
   inconsistency rather than a design decision.
2. **Investigate write latency**: p95 294 ms with both processes near half idle. Enable
   `track_io_timing` and read `pg_stat_database.blk_write_time` to confirm or kill the commit-latency
   hypothesis.
2. **Keep the explicit pool config, but not for throughput.** It did not make the API faster. It is
   still right to configure rather than inherit an undocumented default, and
   `connectionTimeoutMillis: 5000` is a genuine robustness win — without it a saturated pool produces
   requests that hang until the client gives up, which is indistinguishable from a hung server and
   produces no error metric at all.
3. **Implement chapter 06 §1's pool gauges.** The pool had to be read from `pg_stat_activity` by hand
   here; `db_pool_connections_waiting` would have put it on the dashboard — and would have shown the
   queue was *not* growing, which is the evidence that rules the pool out in seconds rather than in a
   second full ramp.
4. **Then re-test.** Every number here is a baseline to beat.

## Verify

```bash
# 1. k6 installed, scripts parse before any load is applied
k6 version && for f in loadtest/*.js; do k6 inspect "$f" >/dev/null && echo "ok $f"; done

# 2. Smoke first, always
k6 run loadtest/smoke.js
# expected: checks 100%, http_req_failed 0.00%

# 3. THE check that validates the whole run — no 429s under rapid fire
for i in $(seq 1 150); do curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/api/v1/forms; done | sort | uniq -c
# expected: 150 x 401 (the auth guard). ANY 429 means THROTTLE_LIMIT did not
#           apply — you are not running via loadtest/run-api.sh

# 4. Production build, not ts-node
ps aux | grep '[n]ode dist/main'
# expected: one process. `nest start` or ts-node means the numbers are invalid

# 5. The pool is what you think it is, during a run
docker exec openform-postgres psql -U openform -d openform -tA \
  -c "select state, count(*) from pg_stat_activity where datname='openform' group by state"

# 6. Who is actually saturated — the question §5 exists to answer
ps -p $(pgrep -f 'node dist/main' | head -1) -o %cpu=
docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}' openform-postgres
ps -p $(pgrep -x k6 | head -1) -o %cpu=
# expected at saturation: node >100%, postgres well under, k6 low. If k6 is high,
#           you are measuring the client and the result is a floor

# 7. Clean up what the write scenario inserted
docker exec openform-postgres psql -U openform -d openform -c \
  "delete from users where email like 'k6-loadtest-%';"
# Forms and submissions cascade from the user.
```

Step 3 is the one that invalidates everything if skipped. Step 6 is the one that stops you naming the
wrong bottleneck.

## If you skip this

You will size the database pool, the instance, or the Postgres plan by instinct. On this codebase
instinct said "the pool is at its limit, raise the pool" — a conclusion supported by a metric sitting
exactly at its configured maximum, and falsified in four minutes by changing it and re-running. The
actual ceiling is single-threaded CPU in the Node process, which no amount of database capacity
touches.

And if you measure but do not profile, you will believe the second answer too. "Node is CPU-bound, so
it must be TypeORM and serialisation" was a reasonable inference from CPU percentages, consistent
with every number available, and wrong: 38% of the process was the rate limiter, put there by the
test setup, while TypeORM was under 1%. CPU utilisation tells you *that* something is burning the
thread. Only a profile tells you *what*.

## See also

- [05 — Instrumenting NestJS](./05-instrumenting-nestjs.md) — the metrics this test reads
- [06 — Domain & database metrics](./06-domain-and-db-metrics.md) — §1's pool gauges, item 3 above
- [07 — Runtime metrics](./07-runtime-metrics.md) — event-loop lag, and why it is the signal here
- [Dashboard walkthrough](./dashboard-walkthrough.md) — what to watch while a ramp runs

---

Back to: [README](./README.md)
