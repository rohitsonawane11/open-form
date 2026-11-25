# 11 — Loki and logs

## Why

Metrics told you the error ratio went to 4%. They cannot tell you *which* submissions failed or
why. That is a log question, and right now your logs only exist in a terminal — gone when the
process restarts, unsearchable, and impossible to line up against a spike on a graph.

Loki fixes the storage and the querying. The interesting part is the correlation: the `requestId`
that [`05-request-context.md`](../05-request-context.md) already generates becomes the key that
takes you from a spike in Grafana to the exact request that caused it.

> This chapter keeps `nestjs-pino`. An earlier draft replaced it with winston; §1 explains why that
> was reversed. The practical upshot is that the shipping path below needs **no application code
> changes at all** — the one change to `app.module.ts` is three lines, and it fixes a correlation gap
> that exists today regardless of which logger you use.

## 1. Why pino stays

[`04-logger.md`](../04-logger.md) chose pino for throughput, and that choice holds. It is the faster
logger by a wide margin, and it gets there by doing less: minimal serialisation, and an explicit
philosophy that shipping logs somewhere is a collector's job, not the application's.

That philosophy is the reason this chapter is short. The decoupled path in §4 is the production
standard, and pino is already shaped for it — in production it writes newline-delimited JSON to
stdout, which is exactly what a collector wants to read. There is nothing to add.

What winston would have bought: transports as first-class config, so a Loki destination is a few
declarative lines in the logger rather than a separate process. That matters when the application
must own delivery. Once a collector owns delivery, it buys nothing, and it costs:

- **Throughput.** pino is typically several times faster. Irrelevant at this application's volume,
  and the kind of irrelevant that stops being irrelevant without warning.
- **Formatting on the request path.** winston formats in-process. pino's `transport` option moves
  that to a worker thread, which is why its pretty-printing in development costs the main thread
  nothing.
- **Work to stand still.** The redaction in `app.module.ts`, the `autoLogging.ignore` that keeps
  `/health` probes out of the log, and the `pino-pretty` development output would all need
  reimplementing — and automatic HTTP request logging has no winston equivalent at all, so it would
  have to be rebuilt as middleware.

So: keep pino, and remove the two unused winston packages so nobody has to guess which logger is
live.

```bash
pnpm remove nest-winston winston-loki
```

> `winston-loki` was the direct-push transport this chapter originally used. Its pino equivalent is
> `pino-loki`, and §4 explains why neither is the recommended path.

## 2. Loki's data model, which is not Prometheus's

The single most important thing in this chapter, because the instinct carried over from metrics is
actively harmful here.

Loki indexes **only labels**. The log line itself is stored compressed and unindexed. A query
selects streams by label, then brute-force greps the matching content. This makes Loki cheap to run
and fast at `{app="open-form"} |= "9f3c"`.

The consequence: **labels in Loki must be fewer and smaller than labels in Prometheus.** A unique
label combination creates a **stream**, each stream is a separate set of chunks, and high label
cardinality fragments storage into millions of tiny chunks — the documented way to make Loki slow
and expensive.

| Belongs in a Loki label | Belongs in the log line |
|---|---|
| `app`, `env`, `container`, `job` | `requestId` |
| `level` (6 values) | `userId`, `formId` |
| | route, status code, duration |
| | the message itself |

So `requestId` is **not** a label, and that feels wrong until you see the query: `|= "abc123"` is a
substring scan over a stream already narrowed by app and time, and it returns in milliseconds. You
do not need an index for it.

> The rule: a Loki label answers "which firehose", never "which request". Putting `requestId` in a
> label creates one stream per request — the pathological case, and the mistake that makes people
> conclude Loki does not work.

## 3. The one change your app needs

There is a real gap in the logging setup, and it is not the logger. `src/app.module.ts` configures
`pinoHttp` with a level, `autoLogging.ignore`, `redact` and a transport — but **no `customProps` and
no `genReqId`**. So the `requestId` produced by `src/common/context/request-context.ts` reaches the
`X-Request-Id` response header and the exception filter's message, and **never reaches a log line**.

Which means §7's correlation workflow — spike on a graph, to the exact request that caused it —
cannot work today. This is the fix:

```ts
// src/app.module.ts — inside pinoHttp, alongside the existing options
import { getRequestId } from './common/context/request-context';

        pinoHttp: {
          level: config.getLogLevel(),

          // Attaches requestId to every log line pino emits.
          //
          // It reads from the AsyncLocalStorage store established by
          // requestIdMiddleware, which main.ts registers with app.use() BEFORE
          // anything else — so by the time any log line is written, inside a
          // handler or in the exception filter, the store is populated.
          //
          // customProps rather than genReqId deliberately: genReqId would have
          // pino generate its own id, giving you two unrelated identifiers for
          // one request. The id already exists; this just surfaces it.
          customProps: () => ({ requestId: getRequestId() }),

          autoLogging: {
            ignore: (req) => req.url?.startsWith('/health') ?? false,
          },

          // PRD §14: never log credentials, answer bodies or OAuth codes.
          //
          // The existing two entries cover the headers. These add the request
          // bodies that carry secrets — without them, any handler or
          // interceptor that logs `req.body` publishes a plaintext password.
          redact: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.body.password',
            'req.body.currentPassword',
            'req.body.newPassword',
            'req.body.token',
            'req.body.code',
            // PRD §14 names submitted answers explicitly. This is the one most
            // likely to be forgotten, because it is not obviously a secret —
            // it is user-submitted form data, which may be anything.
            'req.body.answers',
          ],
          // ...customSuccessMessage, customErrorMessage and transport unchanged
        },
```

> **pino's redaction is path-based, not key-based**, and `04-logger.md` already makes this point:
> it scrubs only the paths you enumerate. A secret nested somewhere you did not list — inside an
> array, under a differently-named wrapper — goes through in the clear. Wildcards help
> (`req.body.*.password`) but do not close it. The alternative is a key-based walk that redacts by
> name wherever it appears, at the cost of traversing every logged object. Know which one you have;
> the Verify step at the end of this chapter is how you check it still works.

Everything else in the logger stays exactly as it is. No new files, no module swap, no `main.ts`
change.

## 4. Shipping: stdout and a collector

The app writes JSON to stdout and knows nothing about Loki. Docker captures stdout. A collector —
Grafana Alloy — tails Docker's logs and pushes to Loki.

**This requires no application changes.** `app.module.ts` already sets
`transport: config.isProduction() ? undefined : { target: 'pino-pretty' }`, so in production pino
writes raw newline-delimited JSON to stdout, which is precisely the input a collector wants. The
entire shipping layer is the two containers in §5 and one config file.

```alloy
// alloy/config.alloy
// Alloy replaced Promtail, which reached end of life in early 2025. This is
// Alloy's own configuration language, not YAML.

// Ask Docker what containers exist. Service discovery, exactly like
// Prometheus's — not a static list, so a new container is picked up with no
// config change.
discovery.docker "containers" {
  host = "unix:///var/run/docker.sock"
}

discovery.relabel "containers" {
  targets = discovery.docker.containers.targets

  // Docker container names arrive with a leading slash. Strip it, and keep ONE
  // label — §2's rule applied at the collector.
  rule {
    source_labels = ["__meta_docker_container_name"]
    regex         = "/(.*)"
    target_label  = "container"
  }
}

loki.source.docker "containers" {
  host       = "unix:///var/run/docker.sock"
  targets    = discovery.relabel.containers.output
  forward_to = [loki.process.app.receiver]
}

loki.process "app" {
  // Parse the JSON pino wrote, so `level` can be promoted to a label and the
  // real event time can replace the ingestion time.
  //
  // Note pino's own field names: the level is `level` and the timestamp is
  // `time`, not `timestamp`. Getting this wrong is silent — the stage simply
  // extracts nothing, `level` never becomes a label, and every line is stamped
  // with Alloy's read time instead.
  stage.json {
    expressions = {
      level = "level",
      time  = "time",
    }
  }

  // Only `level` becomes a label: six bounded values. requestId stays in the
  // line, to be grepped.
  stage.labels {
    values = { level = "level" }
  }

  // Without this, every line is stamped with the moment Alloy read it, and a
  // backlog after a restart arrives as one burst "now" rather than at the times
  // things actually happened.
  //
  // UnixMs, because pino writes `time` as epoch milliseconds. RFC3339 here
  // would fail to parse every line and silently fall back to ingestion time.
  stage.timestamp {
    source = "time"
    format = "UnixMs"
  }

  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = "http://loki:3100/loki/api/v1/push"
  }
}
```

> **pino writes `level` as a number, not a string.** By default `30` is info, `40` warn, `50` error.
> Promoted straight into a label that gives you `level="30"`, which is unreadable in every Grafana
> query you will write and makes `{level="error"}` match nothing. Two ways to fix it, and the first
> is better because it fixes the logs themselves rather than one consumer of them:
>
> ```ts
> // src/app.module.ts — inside pinoHttp
> formatters: {
>   // Emit the label rather than the number, so the JSON is readable on its own
>   // and every downstream tool agrees on what a level is.
>   level: (label) => ({ level: label }),
> },
> ```
>
> Alternatively map the numbers in Alloy with a `stage.template`, which leaves the raw logs numeric.
> Prefer the first unless something else already depends on the numeric form.

Why this is the production answer:

- **The app cannot lose logs it has already written.** stdout is written synchronously to Docker's
  log driver; the collector reads from there. A crash loses nothing already emitted.
- **Retry and backpressure belong to the collector**, which is designed for it and whose memory
  pressure is not your application's.
- **Shipping changes without a deploy.** New label, new destination, added parsing — collector
  config only.
- **It works for everything.** Postgres, Prometheus and Grafana all log to stdout too, and all three
  are now collected with no per-service work.

### The alternative: pushing from the app

For completeness, since it is the first thing most people reach for. `pino-loki` is a pino transport
that posts batches straight to Loki — the pino equivalent of `winston-loki`. It is **not installed**,
and it is not recommended here. The reasoning is worth keeping because it generalises to any
in-process log shipper:

- **Logs die with the process.** A batch sits in memory until the flush interval. A crash — which is
  exactly when the logs matter most — loses precisely the lines that would explain it. stdout has
  already been handed to the log driver and survives.
- **The app owns retry and backpressure.** Loki slow or down means a buffer growing inside your API
  process. A logging outage becomes a memory problem in the thing that is supposed to be serving
  requests.
- **Shipping is coupled to deploys.** Changing a label, an endpoint or a parsing rule means a
  release.

Use it when there is genuinely no collector available — a managed platform that gives you no access
to container logs, for instance. Otherwise the collector is both simpler and more reliable, which is
an unusual combination worth taking.

## 5. The containers

```yaml
# docker-compose.yml
  loki:
    image: grafana/loki:latest
    container_name: loki
    restart: unless-stopped
    command: -config.file=/etc/loki/local-config.yaml
    ports:
      - "3100:3100"
    volumes:
      - ./loki/local-config.yaml:/etc/loki/local-config.yaml:ro
      - loki-data:/loki

  alloy:
    image: grafana/alloy:latest
    container_name: alloy
    restart: unless-stopped
    command:
      - run
      - --server.http.listen-addr=0.0.0.0:12345
      - /etc/alloy/config.alloy
    volumes:
      - ./alloy/config.alloy:/etc/alloy/config.alloy:ro
      # Read containers and their logs. Read-only, and still a large amount of
      # access — the docker socket is effectively root on the host, so this
      # container is as trusted as the daemon itself.
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - /var/lib/docker/containers:/var/lib/docker/containers:ro
    ports:
      - "12345:12345"
    depends_on:
      - loki

volumes:
  loki-data:
```

```yaml
# loki/local-config.yaml
# Single-binary mode: every Loki component in one process, filesystem storage.
# Correct for one machine; production at scale uses object storage and separate
# read/write paths.
auth_enabled: false

server:
  http_listen_port: 3100
  # Loki is chatty at info. This keeps its own logs from dominating the logs it
  # is collecting — including, recursively, its own.
  log_level: warn

common:
  instance_addr: 127.0.0.1
  path_prefix: /loki
  storage:
    filesystem:
      chunks_directory: /loki/chunks
      rules_directory: /loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory

schema_config:
  configs:
    # `from` must be a date in the PAST or Loki rejects writes until it arrives.
    - from: 2024-01-01
      # TSDB is the current index; boltdb-shipper is legacy. v13 is the current
      # schema. Copying an older tutorial here is the usual cause of a Loki that
      # starts and then refuses every write.
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

limits_config:
  # Reject anything older than this, so a misconfigured collector cannot
  # backfill weeks of logs at once.
  reject_old_samples: true
  reject_old_samples_max_age: 168h
  # The cardinality guard from §2, enforced server-side. If a label explosion
  # happens anyway, this is what stops it.
  max_label_names_per_series: 15
  # 7 days. Logs are far larger per unit of information than metrics, so
  # retention here is a cost decision in a way that chapter 02 §6's was not.
  # Note this is a key INSIDE limits_config — there is no top-level retention
  # setting, and Loki rejects unknown top-level keys outright rather than
  # ignoring them.
  retention_period: 168h

compactor:
  working_directory: /loki/compactor
  # Retention is NOT enforced unless the compactor is told to do it. Without
  # these two lines your retention_period is documentation, and the disk fills.
  retention_enabled: true
  delete_request_store: filesystem
```

And the Grafana data source, following chapter 09's pattern:

```yaml
# grafana/provisioning/datasources/loki.yml
apiVersion: 1

datasources:
  - name: Loki
    type: loki
    uid: loki
    access: proxy
    url: http://loki:3100
    editable: false
    jsonData:
      # The correlation feature from §6: turns a field in a log line into a
      # clickable link. `datasourceUid` points at a TRACING source normally;
      # with none, internalLink is omitted and the regex still extracts the
      # value for display.
      derivedFields:
        - name: requestId
          # Matches the requestId field pino emits via customProps (§3).
          matcherRegex: '"requestId":"([^"]+)"'
          url: '$${__value.raw}'
```

## 6. LogQL

A LogQL query has two parts: a **stream selector** (required, label matchers, like PromQL) and a
**pipeline** (optional, filters and parsers).

```logql
# Select a stream. Always the first thing, and always as narrow as possible —
# everything after this scans what this returns.
{container="open-form-api"}

# Substring filter. |= contains, != does not contain, |~ regex, !~ not regex.
# This is how you find a request by id WITHOUT requestId being a label (§2).
{container="open-form-api"} |= "9f3c0f1e-0000-4000-8000-000000000000"

# Parse the JSON, so fields become queryable
{container="open-form-api"} | json

# Filter on a parsed field. Note `level` is also a label here, promoted by
# Alloy — matching on the LABEL is far cheaper, because it narrows the streams
# before any line is read.
{container="open-form-api"} | json | level="error"
{container="open-form-api", level="error"}          # cheaper, same result

# Chain filters. Order matters for cost: put the cheapest, most selective
# filter first so later stages see fewer lines.
{container="open-form-api"} |= "submission" | json | statusCode >= 500

# Formatting, for a readable panel
{container="open-form-api"} | json | line_format "{{.requestId}} {{.message}}"
```

### Metrics from logs

LogQL can aggregate, which is how you get a number out of text:

```logql
# Error lines per second — a METRIC derived from logs
sum(rate({container="open-form-api", level="error"}[5m]))

# Top error messages in the last hour
topk(10, sum by (message) (count_over_time({container="open-form-api"} | json | level="error" [1h])))
```

> Resist using this as a substitute for a counter. Chapter 01 §2 explains why: `rate()` over a
> metric reads a few bytes; `rate()` over logs decompresses and scans every matching line in the
> window. It is the right tool for a question you did not anticipate, and the wrong tool for one you
> did.

## 7. Correlation, which is the whole point

The workflow this chapter exists to enable:

1. The RED dashboard shows the 5xx ratio spiking at 14:02.
2. Drag-select that window on the panel. Grafana propagates the time range.
3. Switch to a Logs panel, or **Explore → Loki**, with `{container="open-form-api", level="error"}`.
4. Read the error. Copy its `requestId`.
5. Query `{container="open-form-api"} |= "<that requestId>"` to get **every** line from that single
   request — middleware, guard, service, exception filter — in order.

Step 5 is what `requestId` was built for in `05-request-context.md`, and it does not work today
because the id never reaches a log line. The three-line `customProps` addition in §3 is what
connects it.

Make it one click with a mixed dashboard: add a Logs panel to `api-red.json` using the `loki` data
source, with the same time range as every other panel. A spike and its explanation, on one screen.

> One gap worth knowing: `setContextUserId`/`getContextUserId` exist in
> `src/common/context/request-context.ts` and are **never called** — the JWT strategy does not
> populate `userId`. So logs can be correlated by request but not yet by user. Calling
> `setContextUserId` in the JWT strategy's `validate()` is a two-line change that makes "show me
> everything this user did" possible.

## Verify

```bash
# 1. Validate both configs BEFORE starting anything. Each tool validates its
#    own config far better than a generic YAML parser can
docker run --rm -v "$PWD/loki/local-config.yaml:/c.yaml:ro" \
  grafana/loki:latest -config.file=/c.yaml -verify-config
# expected: exit 0, no output. Unknown keys are errors, not warnings

docker run --rm -v "$PWD/alloy/config.alloy:/c.alloy:ro" grafana/alloy:latest validate /c.alloy
# expected: exit 0. `fmt` instead of `validate` will also reformat it for you

# 1b. Loki is ready. 503 for the first ~30s is normal
docker compose up -d loki
sleep 20
curl -s localhost:3100/ready
# expected: ready

# 2. Alloy is running and its own pipeline is healthy
docker compose up -d alloy
sleep 10
curl -s localhost:12345/-/ready
# expected: Alloy is ready. Check the UI at localhost:12345 if not — it shows
#           each component's state and is far better than the logs

# 3. Loki knows which labels exist. The cardinality check from §2
curl -s "localhost:3100/loki/api/v1/labels" | jq -r '.data[]'
# expected: container, level, and little else. If requestId appears here, §2 has
#           been violated and you are creating one stream per request
curl -s "localhost:3100/loki/api/v1/label/level/values" | jq -r '.data[]'
# expected: info, warn, error... If you see 30, 40, 50 instead, pino is emitting
#           numeric levels and the `formatters` fix in §4 has not been applied —
#           {level="error"} will match nothing until it is

# 4. Count streams per label value — the number that must stay small
curl -s "localhost:3100/loki/api/v1/label/container/values" | jq -r '.data[]'
# expected: one entry per container, single digits

# 5. Logs are arriving. Query the last 5 minutes
curl -sG "localhost:3100/loki/api/v1/query_range" \
  --data-urlencode 'query={container="prometheus"}' \
  --data-urlencode "start=$(($(date +%s) - 300))000000000" \
  --data-urlencode "end=$(date +%s)000000000" | jq -r '.data.result | length'
# expected: 1 or more streams. 0 means Alloy is not forwarding — check its UI

# 6. The requestId round trip, end to end. THE test for this chapter
RID=$(curl -s -D- -o /dev/null localhost:3000/api/v1/forms | grep -i '^x-request-id:' | tr -d '\r' | awk '{print $2}')
echo "requestId: $RID"
sleep 8
curl -sG "localhost:3100/loki/api/v1/query_range" \
  --data-urlencode "query={container=\"open-form-api\"} |= \"$RID\"" \
  --data-urlencode "start=$(($(date +%s) - 120))000000000" \
  --data-urlencode "end=$(date +%s)000000000" | jq -r '.data.result[].values[][1]'
# expected: the log lines for that one request. EMPTY means customProps (§3)
#           is not applied, which is the gap this chapter exists to close

# 7. Grafana can reach Loki
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" -X POST localhost:5001/api/datasources/uid/loki/health | jq
# expected: {"status":"OK",...}

# 8. Redaction holds. Log in with a wrong password and confirm nothing leaks
curl -s -X POST localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"nobody@example.com","password":"hunter2"}' -o /dev/null
sleep 8
curl -sG "localhost:3100/loki/api/v1/query_range" \
  --data-urlencode 'query={container="open-form-api"} |= "hunter2"' \
  --data-urlencode "start=$(($(date +%s) - 120))000000000" \
  --data-urlencode "end=$(date +%s)000000000" | jq -r '.data.result | length'
# expected: 0. Anything else is a PRD §14 violation and stops everything else
```

Step 8 is non-negotiable. Run it after any change to the logger, because a redaction regression is
invisible until it is a breach.

## If you skip this

Logs stay in a terminal. Every metric spike becomes "something is wrong, somewhere" with no path to
the request that caused it, and `requestId` remains a header that correlates nothing — present in
every response and absent from every log line, which is the worst of both.

---

Previous: [10 — Building dashboards](./10-dashboards.md) · Next: [12 — Alerting](./12-alerting.md)
