# 02 — Prometheus setup, line by line

## Why

Prometheus is already running in this repository, and getting it there took two debugging rounds.
Both failures were ordinary, both are the most common first-time failures, and both are explained by
facts about how the container is built rather than anything about monitoring. This chapter covers
those facts.

By the end you should be able to read `prometheus.yml` and predict what Prometheus will do, rather
than changing a line and refreshing the Targets page to find out.

## 1. What Prometheus actually is

Three things in one binary:

1. **A scraper.** On a timer, it makes an HTTP GET to each configured target and parses the plain
   text it gets back. Nothing is pushed to it. Your app does not know Prometheus exists.
2. **A time-series database.** It appends each scraped sample to local disk, keyed by metric name
   and labels, timestamped at scrape time.
3. **A query engine and rule evaluator.** It serves PromQL over that data, and on a second timer it
   evaluates recording and alerting rules written in the same language.

The pull model is the design decision everything else follows from. It means: your app only has to
expose a text endpoint and has no network dependency on the monitoring stack; Prometheus can tell
the difference between "the target is down" and "the target is up and reporting zero" (a push model
cannot); and anything that cannot be polled — a batch job that exits, a serverless function — needs
a separate component, the Pushgateway, which you do not have and should not add casually.

## 2. The compose service

```yaml
# docker-compose.yml
  prometheus:
    image: prom/prometheus:latest
    container_name: prometheus
    ports:
      # host:container. 9090 is Prometheus's own port and never changes; 9000 is
      # the port you type in a browser. They are allowed to differ and here they
      # do, which is the source of half the confusion in chapter 09.
      - "9000:9090"
    volumes:
      # The config directory, read-only as far as Prometheus is concerned. The
      # container looks for /etc/prometheus/prometheus.yml and nothing else —
      # see section 3.
      - ./prometheus:/etc/prometheus
      # The TSDB. A named volume, not a bind mount: the image runs as the
      # `nobody` user, and a bind-mounted host directory owned by you would be
      # unwritable, so Prometheus would exit on startup unable to open its
      # write-ahead log.
      - prometheus_data:/prometheus

volumes:
  prometheus_data:
```

Pin the image in production. `:latest` is acceptable while learning and is how a major-version
upgrade silently changes your query semantics — Prometheus 3 removed behaviours that Prometheus 2
tolerated. Check what you are actually running:

```bash
docker exec prometheus prometheus --version
# prometheus, version 3.16.0
```

### The default command

The image's entrypoint is `/bin/prometheus` and its default arguments are:

```
--config.file=/etc/prometheus/prometheus.yml
--storage.tsdb.path=/prometheus
```

That is the whole reason the volume paths above are what they are. Both are **flags**, not config
file settings, and that split matters: anything that would change where the config lives, how much
disk to use, or how the web server behaves cannot be set from inside the config file, because
Prometheus would have to read the config to find out how to read the config. Flags you will
eventually want:

```yaml
# docker-compose.yml — overriding the default command adds these ON TOP of the
# defaults, which means you must restate the defaults too or Prometheus will
# look for its config in the current working directory and fail.
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.path=/prometheus'
      # How long to keep samples. Default 15d. Disk is the constraint; see §6.
      - '--storage.tsdb.retention.time=30d'
      # A hard disk ceiling. Whichever of time/size is hit first wins. Worth
      # setting on a small VM so Prometheus deletes data rather than filling the
      # root filesystem and taking the app down with it.
      - '--storage.tsdb.retention.size=10GB'
      # Lets you POST to /-/reload to pick up config changes without a restart,
      # which keeps the TSDB warm. Chapter 12 uses this for rule changes.
      - '--web.enable-lifecycle'
```

> `--web.enable-lifecycle` turns `/-/reload` and `/-/quit` into unauthenticated endpoints that
> anyone able to reach port 9090 can call. Fine behind a private network, a liability on a public
> one. Chapter 13 deals with exposure.

## 3. Failure one — the config file Prometheus never read

The container exited immediately with status 2 and this in the log:

```
level=ERROR msg="Error loading config (--config.file=/etc/prometheus/prometheus.yml)"
  err="open /etc/prometheus/prometheus.yml: no such file or directory"
```

The file existed. It was named `prometheus.yaml`.

Prometheus does not search for a config file, does not accept both spellings, and does not fall back
to a default config. `--config.file` names one exact path, the default value of that flag ends in
`.yml`, and the YAML specification's own recommendation of `.yaml` is irrelevant here. The fix was
`git mv prometheus/prometheus.yaml prometheus/prometheus.yml`.

Two general lessons worth more than the specific fix:

- **A container that exits is not a container that is running.** `docker compose ps` only lists
  running services by default; the stopped Prometheus was invisible until `docker ps -a` showed
  `Exited (2)`. When something is unreachable, check it is alive before you debug the network.
- **Read the log before forming a theory.** `docker logs prometheus` named the exact missing path on
  one line.

## 4. Failure two — `localhost` inside a container

With Prometheus running, the target showed DOWN:

```
Error scraping target: Get "http://localhost:3000/api/v1/metrics":
  dial tcp [::1]:3000: connect: connection refused
```

`localhost` is not a place. It resolves to the loopback interface of whoever asks. Asked from your
shell, that is your Mac, where NestJS is listening. Asked from inside the Prometheus container, it
is that container's own network namespace, where nothing listens on 3000 — hence `[::1]:3000`
refused, the container's own IPv6 loopback.

Three addresses, three meanings, and you need all three:

| From | To | Address | Used in |
|---|---|---|---|
| Your browser | Prometheus | `localhost:9000` | the address bar |
| Grafana container | Prometheus container | `prometheus:9090` | the Grafana data source (chapter 09) |
| Prometheus container | your app on the host | `host.docker.internal:3000` | `prometheus.yml`, now |

The middle row works because Compose puts every service on a shared network with DNS entries for
each service name — and it uses the **container** port 9090, not the published 9000, because the
traffic never leaves the Docker network. Pasting `prometheus:9090` into Safari fails for the mirror
image of the reason `localhost:3000` failed inside the container.

`host.docker.internal` is a Docker Desktop convenience that resolves to the host machine. It does
**not** exist on Linux Docker Engine by default; there you add
`extra_hosts: ["host.docker.internal:host-gateway"]` to the service. Once the app itself is
containerised — [`19-deployment.md`](../19-deployment.md) adds the Dockerfile — this target becomes
the service name `app:3000` and the problem disappears.

## 5. `prometheus.yml`, every directive

Here is the current file, annotated, plus the directives you have not needed yet.

```yaml
# prometheus/prometheus.yml

global:
  # How often to scrape every target that does not override it. The default is
  # 1m. 15s is the common production choice and the one to use: `rate()` needs
  # several samples inside its window to produce a number at all (chapter 04
  # §3), so a 1m interval forces 4m+ rate windows and makes every graph a
  # smeared, late version of what happened.
  scrape_interval: 15s

  # Give up on a scrape after this long. Must be <= scrape_interval, or scrapes
  # queue behind each other. 5s is sane: an endpoint that takes longer than that
  # to render its metrics has its own problem, and you want the target marked
  # DOWN rather than a scraper blocked waiting for it.
  scrape_timeout: 5s

  # How often to evaluate recording and alerting rules. Keep it equal to
  # scrape_interval — evaluating faster than new data arrives just re-computes
  # identical results, and evaluating slower delays every alert by the
  # difference. Chapter 12 relies on this.
  evaluation_interval: 15s

  # Labels stapled onto every series this server exports to anything outside
  # itself — federation, remote write, and crucially Alertmanager, which uses
  # them to tell two Prometheus servers apart in a deduplicated alert.
  external_labels:
    monitor: 'open-form'
    environment: 'local'

# Where alerts go once a rule fires. Prometheus evaluates rules; Alertmanager
# decides who gets told and how often. Chapter 12 adds the container.
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager:9093']

# Rule files, loaded on startup and on /-/reload. Globs are allowed. Both
# recording rules and alerting rules live here. Chapter 12 fills this in.
rule_files:
  - '/etc/prometheus/rules/*.yml'

scrape_configs:
  # The job name becomes the `job` label on every series from these targets. It
  # is how you say "all instances of the API" in a query, so name it after the
  # service, not the host.
  - job_name: 'nestjs-open-form'

    # Path to GET. Default /metrics. Ours differs because the controller sits
    # under the app's global prefix — app.setGlobalPrefix('api/v1') in main.ts
    # applies to it like any other controller.
    metrics_path: /api/v1/metrics

    # Per-job overrides of the global values. Use sparingly: a job scraped on a
    # different interval needs different rate windows to read correctly.
    # scrape_interval: 30s

    # http or https. Chapter 13 covers the TLS and auth options that pair with
    # this once /metrics is not on a private network.
    scheme: http

    # Static targets: a hand-written list. Correct for a fixed, small set.
    # Anything that scales or moves uses service discovery instead —
    # docker_sd_configs, dns_sd_configs, kubernetes_sd_configs — which ask an
    # API what exists rather than being told.
    static_configs:
      - targets:
          - 'host.docker.internal:3000'
        # Extra labels attached to every series from these targets. Useful for
        # splitting one job across environments or regions.
        labels:
          environment: 'local'

  # Prometheus scraping itself. Add this — it is not on by default in a
  # hand-written config, and without it you cannot answer "how many series am I
  # storing", "are my rules evaluating", or "are scrapes timing out". Chapters
  # 03 and 13 both need `prometheus_tsdb_head_series` from here, and chapter 14
  # diagnoses scrape failures with `scrape_duration_seconds`.
  #
  # `localhost:9090` is correct in THIS target and nowhere else in the stack:
  # the scraper and the target are the same process, so loopback resolves to
  # the right place. Note the container port 9090, not the published 9000.
  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']
```

### Two labels you get for free

Every scraped series arrives with `job` (from `job_name`) and `instance` (the `host:port` that was
scraped). You do not set these and you should not overwrite them: `instance` is how you ask "is it
only one replica misbehaving", which is the second question in most incidents.

### `relabel_configs` versus `metric_relabel_configs`

Both rewrite labels; they run at different moments, and confusing them wastes an afternoon.

```yaml
    # Runs BEFORE the scrape, on the target's own discovery labels. This is how
    # you rewrite the address to scrape, drop targets entirely, or move
    # discovery metadata into a real label. Dropping here means never fetching.
    relabel_configs:
      # Keep a meaningful instance label when scraping through a proxy or an
      # exporter that fronts something else.
      - source_labels: [__address__]
        target_label: instance

    # Runs AFTER the scrape, on each sample's labels, before storage. This is
    # the cardinality emergency brake: a noisy metric you cannot remove at
    # source gets dropped here.
    metric_relabel_configs:
      - source_labels: [__name__]
        regex: 'nodejs_heap_space_size_.*'
        action: drop
```

Mnemonic: `relabel_configs` decides **what to scrape**; `metric_relabel_configs` decides **what to
keep**. Dropping at the source — not emitting the metric at all — is better than either, because
both still cost the scrape.

### Check the file before restarting

`promtool` ships inside the image and parses the config exactly as the server would:

```bash
docker run --rm --entrypoint promtool -v "$PWD/prometheus:/p" prom/prometheus check config /p/prometheus.yml
```

Do this before every restart. It is the difference between a typo caught in two seconds and a
container that exits while you wonder why the Targets page is stale.

## 6. The storage model, briefly

Enough to size a disk and understand retention.

Samples arrive into an in-memory **head block** and are simultaneously appended to a **write-ahead
log** on disk, so an unclean shutdown loses nothing. Every two hours the head is compacted into an
immutable on-disk block; older blocks are merged into larger ones over time. Deletion happens per
block, which is why retention is approximate — Prometheus drops whole blocks once every sample in
them has aged out.

A sample costs roughly **1–2 bytes** after compression, because Prometheus delta-encodes timestamps
and XOR-encodes float values that mostly change slowly. So:

```
bytes/day = series x (86400 / scrape_interval_seconds) x ~2
```

At 15s and 10,000 series: `10000 x 5760 x 2` ≈ **115 MB/day**, about 3.5 GB/month. Which tells you
the thing worth internalising: **retention is cheap and cardinality is not.** Doubling retention
doubles disk. Doubling series doubles disk *and* memory *and* query time, and memory is what gets
you killed.

Prometheus local storage is deliberately not durable, replicated, or clustered. There is no sharding
and no HA built in. For long retention you pair it with `remote_write` to something built for the
job — Thanos, Mimir, Cortex, or a hosted equivalent. Chapter 13 covers that.

## Verify

```bash
# 1. The config parses
docker run --rm --entrypoint promtool -v "$PWD/prometheus:/p" prom/prometheus check config /p/prometheus.yml
# expected: SUCCESS, "0 rule files found" until chapter 12

# 2. Prometheus is running — note `ps` alone hides exited containers
docker compose ps prometheus
docker ps -a --filter name=prometheus --format '{{.Status}}'
# expected: Up N minutes. "Exited (2)" means read the logs, do not debug the network

# 3. It can see itself
curl -s localhost:9000/-/healthy
# expected: Prometheus Server is Healthy.

# 4. The app target is UP — the one that matters
curl -s localhost:9000/api/v1/targets | jq -r '.data.activeTargets[] | "\(.scrapeUrl) \(.health) \(.lastError)"'
# expected: http://host.docker.internal:3000/api/v1/metrics up

# 5. Reproduce failure two on purpose, so you recognise it later
docker exec prometheus wget -qO- http://localhost:3000/api/v1/metrics
# expected: connection refused — the container's own loopback, not your Mac
docker exec prometheus wget -qO- http://host.docker.internal:3000/api/v1/metrics | head -3
# expected: the HELP/TYPE lines of your metrics output

# 6. Prometheus has actually stored something
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=up' | jq '.data.result'
# expected: one entry with value "1" and labels job="nestjs-open-form"
```

Step 5 is the one to actually run. Doing it deliberately, once, is what makes
`dial tcp [::1]:3000: connect: connection refused` self-explanatory the next time rather than a
mystery.

## If you skip this

You will change `prometheus.yml` and restart hopefully. Every networking error between the
containers will look the same and none will be diagnosable, because `localhost`, `prometheus` and
`host.docker.internal` will be three interchangeable spellings rather than three different machines.
And without `scrape_interval` set, you inherit the 1m default, which makes every `rate()` in
chapter 04 either empty or badly smeared — a confusing way to learn PromQL.

---

Previous: [01 — Why observability](./01-why-observability.md) · Next: [03 — Metric types & exposition format](./03-metric-types.md)
