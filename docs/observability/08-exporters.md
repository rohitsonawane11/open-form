# 08 — Exporters, ranked

## Why

Your app can be instrumented because you own its source. Postgres cannot — it does not speak the
Prometheus exposition format and never will. An **exporter** is a small process that translates:
Prometheus scrapes the exporter, the exporter queries the thing, and the thing needs no knowledge
of monitoring at all.

This chapter adds three, and — since you asked which matter most — ranks them rather than
presenting them as equals. They are not equally useful, and two of the three are considerably less
useful on your Mac than they will be on a server.

## 1. The ranking

| Rank | Exporter | Value here | Why |
|---|---|---|---|
| **1** | `postgres_exporter` | **High** | Your pool max is 10 (chapter 06 §1), nothing prunes `sessions`/`auth_tokens` (`PENDING.md §5`), and every endpoint depends on one database. Pool or lock exhaustion is your most likely first real incident |
| **2** | cAdvisor | **Moderate** | Answers "is the app or the database starved", which is the second question in any resource incident. Only meaningful once the app is itself containerised — today it is not |
| **3** | `node_exporter` | **Low now, high later** | Host disk, memory and load. Under Docker Desktop it reports the Linux VM, not macOS, so most of what it says is about a virtual machine you do not care about. Essential the day you deploy to a real VM |

If you only ever run one: run `postgres_exporter`. If the app and database are the only two things
you operate, the ranking is simply "the dependency you cannot see into, then the containers, then
the host".

## 2. The exporter pattern

Before the configs, the shape. All three work identically:

- They are **pulled**, like everything else. Prometheus scrapes the exporter; the exporter does not
  push.
- They translate **on demand**. A scrape of `postgres_exporter` triggers queries against Postgres at
  that moment. A slow database therefore makes the exporter slow, and `scrape_timeout` applies.
- They are **stateless**. Restarting one loses nothing; Prometheus holds the history.
- They get their **own `job_name`**, so `job` distinguishes them in every query.

The one operational consequence worth internalising: an exporter is a dependency that can fail
independently of the thing it monitors. Postgres can be perfectly healthy while
`postgres_exporter` is down, and your dashboard will show no database data at all. Chapter 12
alerts on `up == 0` per job for exactly this reason — monitoring the monitoring.

## 3. `postgres_exporter`

```yaml
# docker-compose.yml
  postgres-exporter:
    image: prometheuscommunity/postgres-exporter:latest
    container_name: postgres-exporter
    restart: unless-stopped
    environment:
      # `postgres` is the Compose service name, resolving on the shared network
      # — the same mechanism chapter 02 §4 described. `sslmode=disable` is
      # acceptable because this connection never leaves the Docker network; on a
      # managed database it must be `require`.
      DATA_SOURCE_NAME: "postgresql://${POSTGRES_USER:-openform}:${POSTGRES_PASSWORD:-openform}@postgres:5432/${POSTGRES_DB:-openform}?sslmode=disable"
    ports:
      # Only needed to curl it from your Mac while learning. In production
      # Prometheus reaches it over the Docker network and this is removed.
      - "9187:9187"
    depends_on:
      postgres:
        # The healthcheck already in the postgres service, reused. Without this
        # the exporter starts first, fails to connect, and its first scrapes are
        # empty for no visible reason.
        condition: service_healthy
```

```yaml
# prometheus/prometheus.yml
  - job_name: 'postgres'
    static_configs:
      - targets: ['postgres-exporter:9187']
```

> **Give it its own read-only role.** The snippet above reuses your application user, which is
> convenient and wrong: the exporter needs to read statistics views, not your tables. Create a
> dedicated role with `pg_monitor` — a built-in role designed exactly for this — and nothing else:
>
> ```sql
> CREATE USER postgres_exporter WITH PASSWORD 'a-different-secret';
> GRANT pg_monitor TO postgres_exporter;
> ```
>
> `pg_monitor` grants visibility into statistics and configuration without any data access.

### What it gives you

```promql
# --- Connection saturation. The one to alert on. ---
# Postgres' max_connections is a SERVER-wide limit shared by every client,
# unlike your pool max which is per application instance. Hitting it means new
# connections are refused outright — including yours, and including psql, which
# is how you discover you cannot log in to fix it.
sum(pg_stat_activity_count) / pg_settings_max_connections

# Connections by state. A rising `idle in transaction` is a bug, not load: a
# transaction opened and never committed holds locks and a connection
# indefinitely. Watch this after any change to transaction handling.
sum by (state) (pg_stat_activity_count)

# --- Table growth. This would have caught PENDING.md §5. ---
# Rows in the tables nothing prunes. Monotonic growth with no cleanup job is
# visible here months before it becomes a disk problem.
pg_stat_user_tables_n_live_tup{relname=~"sessions|auth_tokens"}

# --- Dead tuples and autovacuum. ---
# Postgres marks updated/deleted rows dead until vacuum reclaims them. A high
# dead ratio means queries scan rows that are not there any more — gradual,
# unexplained slowdown on a table whose row count has not changed.
pg_stat_user_tables_n_dead_tup / clamp_min(pg_stat_user_tables_n_live_tup, 1)

# Time since the last autovacuum, in hours. Growing without bound on a busy
# table means autovacuum cannot keep up.
(time() - pg_stat_user_tables_last_autovacuum) / 3600

# --- Cache hit ratio. Below ~0.99 on a small database means it does not fit in
#     shared_buffers and you are reading from disk. ---
sum(pg_stat_database_blks_hit)
  / clamp_min(sum(pg_stat_database_blks_hit) + sum(pg_stat_database_blks_read), 1)

# --- Deadlocks. Should be exactly zero. Any non-zero rate is a code bug, and
#     reset-password's pessimistic_write lock (PENDING.md §6) is the candidate. ---
rate(pg_stat_database_deadlocks[5m])

# --- Database size, for capacity planning ---
pg_database_size_bytes
```

The three to put on a dashboard: connection saturation, `idle in transaction`, and deadlock rate.
The rest are for investigation.

## 4. cAdvisor

Google's container advisor. One container reports CPU, memory, network and disk for **every**
container on the host.

```yaml
# docker-compose.yml
  cadvisor:
    image: gcr.io/cadvisor/cadvisor:latest
    container_name: cadvisor
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      # cAdvisor reads the host's container runtime state directly, which is why
      # it needs this much access. All read-only, and all of it is why cAdvisor
      # is a container you should not expose publicly.
      - /:/rootfs:ro
      - /var/run:/var/run:ro
      - /sys:/sys:ro
      - /var/lib/docker/:/var/lib/docker:ro
      # Required on Apple Silicon and some newer Docker versions; harmless
      # elsewhere.
      - /dev/disk/:/dev/disk:ro
    privileged: true
    devices:
      - /dev/kmsg
```

```yaml
# prometheus/prometheus.yml
  - job_name: 'cadvisor'
    static_configs:
      - targets: ['cadvisor:8080']
```

```promql
# CPU cores used, per container. The `name` label is the container_name from
# your compose file, which is why those are set explicitly in docker-compose.yml.
sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[5m]))

# Memory against its limit. THE container metric: crossing 1.0 is an OOM kill,
# which presents to you as an unexplained restart and to users as dropped
# requests.
container_memory_usage_bytes{name!=""} / container_spec_memory_limit_bytes{name!=""}

# CPU throttling. The subtle one. A container at its CPU quota is not "busy" —
# it is being actively stopped by the kernel, and the symptom is latency with
# CPU usage that looks fine because the quota IS the ceiling.
rate(container_cpu_cfs_throttled_seconds_total{name!=""}[5m])

# Container restarts. Pair with the uptime panel from chapter 07 §6.
changes(container_start_time_seconds{name!=""}[1h])
```

> **cAdvisor is expensive in cardinality.** It emits metrics per container, per filesystem, per
> network interface, per CPU — a default install against a handful of containers can add tens of
> thousands of series, more than the whole rest of this stack combined. Cut it at the scrape with
> the `metric_relabel_configs` pattern from chapter 02 §5, keeping only the families you query:
>
> ```yaml
>     metric_relabel_configs:
>       - source_labels: [__name__]
>         regex: 'container_(cpu_usage_seconds_total|memory_usage_bytes|spec_memory_limit_bytes|cpu_cfs_throttled_seconds_total|start_time_seconds|network_(receive|transmit)_bytes_total)'
>         action: keep
> ```

The honest caveat for today: your NestJS app runs on the host via `pnpm start:dev`, not in a
container. cAdvisor will show you Postgres, Prometheus and Grafana, and nothing about the thing you
actually care about. It becomes useful when [`19-deployment.md`](../19-deployment.md)'s Dockerfile
exists.

## 5. `node_exporter`

```yaml
# docker-compose.yml
  node-exporter:
    image: prom/node-exporter:latest
    container_name: node-exporter
    restart: unless-stopped
    command:
      - '--path.rootfs=/host'
      # The textfile collector, which lets cron jobs and scripts write metrics
      # into a directory for node_exporter to serve. The standard answer for
      # "how do I get a metric out of a backup script".
      - '--collector.textfile.directory=/host/var/lib/node_exporter'
    pid: host
    volumes:
      - '/:/host:ro,rslave'
    ports:
      - "9100:9100"
```

```yaml
# prometheus/prometheus.yml
  - job_name: 'node'
    static_configs:
      - targets: ['node-exporter:9100']
```

```promql
# --- Disk. The classic 3am page, and the one node_exporter justifies itself on. ---
node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}

# Better than a threshold: predict when it hits zero. Alerting four hours ahead
# of exhaustion is actionable; alerting at 90% full is noise on a disk that sits
# at 91% for a year.
predict_linear(node_filesystem_avail_bytes{mountpoint="/"}[6h], 4*3600) < 0

# --- CPU utilisation, derived by subtracting idle. There is no "busy" metric;
#     node_exporter reports time per mode and you invert the idle one. ---
1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))

# --- Memory actually available, which is NOT free memory: Linux uses spare RAM
#     as page cache and reclaims it on demand. Alerting on MemFree pages you
#     constantly and means nothing. ---
node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes

# --- Load average per core. Above 1.0 means more runnable work than CPUs. ---
node_load5 / count(count by (cpu) (node_cpu_seconds_total))
```

### Why it is ranked last for you

Under Docker Desktop on macOS, containers run inside a Linux virtual machine. `node_exporter` mounted
at `/host` therefore reports **that VM's** filesystem, memory and CPU — not your Mac's. The disk it
measures is Docker's virtual disk, the memory is the VM's allocation, and the load average is of a
machine that exists to run containers. Some of this is still meaningful (Docker's disk filling up is
real and will break things), but most of it is not the host you think you are monitoring.

On a Linux server it is a different story entirely: there, `node_exporter` is usually the **first**
exporter anyone installs, because the host is the thing that runs out of disk.

## 6. The full scrape config

All five jobs together, for reference:

```yaml
# prometheus/prometheus.yml
scrape_configs:
  - job_name: 'nestjs-open-form'
    metrics_path: /api/v1/metrics
    static_configs:
      - targets: ['host.docker.internal:3000']

  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']

  - job_name: 'postgres'
    static_configs:
      - targets: ['postgres-exporter:9187']

  - job_name: 'cadvisor'
    static_configs:
      - targets: ['cadvisor:8080']
    metric_relabel_configs:
      - source_labels: [__name__]
        regex: 'container_(cpu_usage_seconds_total|memory_usage_bytes|spec_memory_limit_bytes|cpu_cfs_throttled_seconds_total|start_time_seconds|network_(receive|transmit)_bytes_total)'
        action: keep

  - job_name: 'node'
    static_configs:
      - targets: ['node-exporter:9100']
```

## Verify

```bash
# 1. Config still parses after adding four jobs
docker run --rm --entrypoint promtool -v "$PWD/prometheus:/p" prom/prometheus check config /p/prometheus.yml
# expected: SUCCESS

docker compose up -d postgres-exporter cadvisor node-exporter

# 2. Every target UP. Do this before believing any query below
sleep 15
curl -s localhost:9000/api/v1/targets | jq -r '.data.activeTargets[] | "\(.labels.job) \(.health) \(.lastError)"'
# expected: five jobs, all "up". A DOWN postgres job is almost always
#           DATA_SOURCE_NAME — check `docker logs postgres-exporter`

# 3. Postgres connection headroom
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=sum(pg_stat_activity_count) / pg_settings_max_connections' | jq -r '.data.result[0].value[1]'
# expected: a small fraction, ~0.05 — a handful of connections against 100

# 3a. pg_up is the exporter's own verdict on whether it reached the database.
#     Check this BEFORE concluding a missing pg_* metric means a wrong name
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=pg_up' | jq -r '.data.result[0].value[1]'
# expected: 1. A 0 means the exporter is serving metrics but cannot connect, and
#           only ~45 of its 350 metric families will exist — which looks exactly
#           like a typo in a query until you check this line

# 4. The tables nothing prunes (PENDING.md §5). Record these numbers and
#    compare in a month. Labels are datname/relname/schemaname
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=pg_stat_user_tables_n_live_tup{relname=~"sessions|auth_tokens"}' | jq -r '.data.result[] | "\(.metric.relname) \(.value[1])"'
# expected: one line per table, with current row counts. Note that the
#           pg_stat_user_tables_* family only appears once user tables exist —
#           against an empty database these metrics are absent, not zero

# 5. cAdvisor sees your containers by name
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[5m]))' | jq -r '.data.result[] | .metric.name'
# expected: prometheus, grafana, openform-postgres, cadvisor... and NOT your
#           NestJS app, which runs on the host. That absence is §4's caveat

# 6. Measure what cAdvisor cost you
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=count({job="cadvisor"})' | jq -r '.data.result[0].value[1]'
# expected: a few hundred with the keep filter. Comment the filter out, restart,
#           and compare — the difference is the argument for having it

# 7. node_exporter is measuring the Docker VM, not macOS. Prove it
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=node_filesystem_size_bytes{mountpoint="/"}' | jq -r '.data.result[0].value[1]'
# Compare with: df -h / | awk 'NR==2{print $2}'
# expected: DIFFERENT numbers. That discrepancy is exactly why node_exporter is
#           ranked third here
```

Steps 6 and 7 are the two that teach something beyond "it works". Step 6 quantifies cardinality
cost with a real number; step 7 shows you, concretely, that an exporter measures what it can reach
rather than what you assumed.

## If you skip this

The database stays the one component with no visibility, and it is the component every single
endpoint depends on. Connection exhaustion, `idle in transaction` leaks, dead-tuple bloat and
deadlocks all present identically from the app's side — as slow or failing queries — and the
app-side metrics from chapters 05 and 06 cannot distinguish them.

---

Previous: [07 — Runtime metrics](./07-runtime-metrics.md) · Next: [09 — Grafana & provisioning](./09-grafana-provisioning.md)
