# 14 — Troubleshooting and reference

> Reference, not a build step. Read [01](./01-why-observability.md) once; come back to this one
> whenever something is wrong.

## 1. Decision tree

Start here. It gets you to the right section in two questions.

```
A panel is empty or an alert did not fire
│
├── Is the target UP?                     localhost:9000/targets
│   ├── No  -> §2  Target is DOWN
│   └── Yes
│       ├── Is the metric in /metrics?    curl :3000/api/v1/metrics | grep <name>
│       │   ├── No  -> §3  Metric missing at the source
│       │   └── Yes
│       │       ├── Does Prometheus have it?   /api/v1/query?query=<name>
│       │       │   ├── No  -> §4  Scraped but not stored
│       │       │   └── Yes -> §5  Query or dashboard problem
```

## 2. Target is DOWN

Read `lastError` on the Targets page first — it names the failure precisely.

| Error | Cause | Fix |
|---|---|---|
| `dial tcp [::1]:3000: connect: connection refused` | `localhost` inside a container means the container | `host.docker.internal:3000`, or the service name. Chapter 02 §4 |
| `dial tcp: lookup X: no such host` | DNS name does not exist on that network | Use the Compose **service** name; check both containers are on the same network, and that both are actually running |
| `connection refused` on the right host | Nothing is listening | Is the app running? Right port? |
| `context deadline exceeded` | Scrape took longer than `scrape_timeout` | The `/metrics` render is slow — usually a `collect()` callback doing I/O (chapter 06 §4) or very high cardinality |
| `server returned HTTP status 404` | Wrong `metrics_path` | This app's is `/api/v1/metrics` — the global prefix applies |
| `server returned HTTP status 401` | The endpoint is authenticated | Chapter 13 §1's `authorization` block |
| `invalid metric name` / parse errors | The endpoint returned JSON, HTML, or an envelope | The `ResponseInterceptor` wrapped it; `@Res()` or `@SkipEnvelope()` prevents that |

Before any of that, confirm the container is alive — `docker compose ps` hides exited containers:

```bash
docker ps -a --format '{{.Names}}\t{{.Status}}'
docker logs <name> --tail 30
```

`Exited (2)` means it never started. Read the log; do not debug the network.

## 3. A metric is missing from `/metrics`

In order of likelihood:

**1. It is on the wrong registry.** The commonest cause by a distance. `prometheus.service.ts`
renders a private `new client.Registry()`, so `new Counter({...})` with no `registers` option goes to
`prom-client`'s global default and is never rendered. No error, no warning. Every metric needs
`registers: [registry]` — chapter 05 §1.

**2. It has never been incremented.** `prom-client` emits nothing for a labelled metric whose label
combination has not been observed. This is correct behaviour and looks identical to a bug. Exercise
the code path, or call `.inc(labels, 0)` at startup to pre-create the series.

**3. The module does not export the service.** Nest throws at startup, so check the boot log — this
one does announce itself.

**4. Two registries exist.** Instantiating `PrometheusService` twice — easy in tests — gives two
registries, and the controller renders only one.

**5. `collect()` threw.** An exception inside a collect callback can abort the render. Everything
after the failing metric vanishes, which looks like "the endpoint is truncated".

```bash
# Is it there at all?
curl -s localhost:3000/api/v1/metrics | grep -c '^# HELP'
# Is a specific one there?
curl -s localhost:3000/api/v1/metrics | grep '<metric_name>'
```

## 4. Scraped but not stored

**Prometheus has not scraped yet.** At 15s intervals, wait 15s. `lastScrape` on the Targets page is
authoritative.

**`metric_relabel_configs` dropped it.** Chapter 02 §5. The `keep` filter on the cAdvisor job in
chapter 08 §4 silently drops everything it does not name — including a new metric you expected.

**The sample has a timestamp Prometheus rejected.** Out-of-order or too-old samples are refused:

```promql
rate(prometheus_target_scrapes_sample_out_of_order_total[5m])
rate(prometheus_target_scrapes_sample_duplicate_timestamp_total[5m])
```

**The scrape was partially rejected.** A single malformed line can cost you the whole scrape:

```promql
rate(prometheus_target_scrapes_exceeded_sample_limit_total[5m])
```

## 5. Query and dashboard problems

**Empty result versus error.** Chapter 04 §7.5. An empty result is `"status":"success"` with
`"result":[]`. Grafana renders both as "No data". Always check in Prometheus's own UI first.

**A binary operation returns nothing.** The two sides have different label sets, so nothing matches.
Run each side separately and compare labels; add `on()` or `ignoring()`.

**`histogram_quantile` returns NaN.** `by (le)` is missing, or the buckets have no observations in
the window.

**A rate graph has gaps.** The window is too short for the scrape interval. Use `$__rate_interval`
in Grafana, `[5m]` minimum elsewhere. Chapter 04 §3.

**A panel works in Prometheus and not Grafana.** Almost always the data source `uid`. Chapter 09 §4.

**Every panel on a provisioned dashboard reads "No data" with a plugin error.** The panels are bound
to the wrong datasource. A `uid` that equals another datasource's *name* is ambiguous and Grafana may
resolve it to that one. The log is the only place this is visible — `dsUid=` in a
`Partial data response error` line will not match the uid in your JSON. Chapter 09 §7.

**Provisioning fails with `data source not found`, and dashboards stop provisioning too.** You
changed a provisioned datasource's `uid`. Grafana cannot do that in place; add a `deleteDatasources`
entry for the old name. Chapter 09 §7.

**Values look wrong after a restart.** `rate()` handles resets; raw counter values do not. If you are
reading a counter directly, that is the bug.

**A dashboard edit disappeared.** `allowUiUpdates: true` plus provisioning — your edit was
overwritten on reload. Chapter 09 §5.

## 6. Alerting problems

| Symptom | Cause |
|---|---|
| Rule file edited, nothing changed | Not reloaded. `curl -XPOST localhost:9000/-/reload`, and needs `--web.enable-lifecycle` |
| Rule file has an error | Prometheus keeps the OLD rules running. `/api/v1/rules` shows what is actually loaded — "it parsed" is not "it is live" |
| Alert stuck in Pending | Correct: `for:` has not elapsed. Or the expression keeps flapping false, resetting the timer |
| Alert fires, no notification | Alertmanager. Check `/api/v1/alertmanagers`, then `amtool check-config`, then post a synthetic alert (chapter 12 Verify step 8) |
| Alert never fires during a real outage | The metric was **absent**, so the comparison was empty. Chapter 04 §7.5; add an `absent()` alert |
| Alert fires repeatedly for one incident | A label in the alert changes value, creating a new alert identity each time. Move it to an annotation |
| No alerts at all for a down service | `up == 0` cannot fire if the target was removed from config. Use `absent()` |

## 7. Loki problems

| Symptom | Cause |
|---|---|
| `too many outstanding requests` | Query spans too many streams. Narrow the selector or the time range |
| `entry out of order` | Lines arriving with non-monotonic timestamps. Usually a wrong `stage.timestamp` format |
| No logs at all | Alloy is not forwarding. Its UI at `localhost:12345` shows component health far better than its logs |
| Queries are slow | Too many streams. Check `/loki/api/v1/labels` — anything per-request there violates chapter 11 §2 |
| Logs stop after a restart | `reject_old_samples_max_age` refusing a backlog |
| Loki starts then rejects every write | `schema_config.from` is a future date, or an old `boltdb-shipper`/`v11` config |

## 8. PromQL cheat sheet

```promql
# --- Counters ---
rate(m_total[5m])                    # per-second average, handles resets
increase(m_total[1h])                # total over window
irate(m_total[5m])                   # last two samples only; debug graphs only

# --- Gauges ---
m                                    # current value
deriv(m[5m])                         # per-second change
delta(m[5m])                         # change over window
avg_over_time(m[5m])                 # smoothed
max_over_time(m[1h])                 # peak

# --- Aggregation (rate FIRST, then aggregate) ---
sum(rate(m_total[5m]))
sum by (route) (rate(m_total[5m]))
sum without (instance) (rate(m_total[5m]))
topk(5, sum by (route) (rate(m_total[5m])))
count(up == 1)

# --- Histograms ---
histogram_quantile(0.95, sum by (le) (rate(m_bucket[5m])))
sum(rate(m_sum[5m])) / sum(rate(m_count[5m]))            # mean
sum(rate(m_bucket{le="0.3"}[5m])) / sum(rate(m_count[5m]))  # fraction under 300ms

# --- Absence and defaults ---
absent(up{job="x"})                  # 1 when nothing matches
m or vector(0)                       # substitute zero
clamp_min(m, 1)                      # avoid divide-by-zero

# --- Time ---
m offset 1w                          # a week ago
time() - process_start_time_seconds  # uptime
predict_linear(m[6h], 4*3600)        # extrapolate 4h ahead
changes(m[1h])                       # how many times it changed
resets(m_total[1h])                  # counter restarts

# --- Grafana only ---
$__rate_interval                     # always, inside rate() in a panel
$__range                             # the visible range
```

## 9. Metric naming checklist

- [ ] `snake_case`, ASCII
- [ ] Unit suffix: `_seconds`, `_bytes`, `_ratio`
- [ ] Counters end `_total`
- [ ] Base units — seconds not milliseconds, bytes not MB
- [ ] Ratios are 0–1, not 0–100
- [ ] No label value encoded in the name
- [ ] Every label's value set is enumerable
- [ ] No UUID, email, IP, URL, session id or error message in a label
- [ ] `HELP` text says what it measures and in what unit

## 10. Useful endpoints

```bash
# --- Prometheus (9000) ---
curl -s localhost:9000/-/healthy
curl -s localhost:9000/-/ready
curl -s localhost:9000/api/v1/targets | jq -r '.data.activeTargets[] | "\(.labels.job) \(.health) \(.lastError)"'
curl -s localhost:9000/api/v1/rules   | jq -r '.data.groups[] | "\(.name): \(.rules|length)"'
curl -s localhost:9000/api/v1/alerts  | jq -r '.data.alerts[] | "\(.labels.alertname) \(.state)"'
curl -s localhost:9000/api/v1/alertmanagers | jq -r '.data.activeAlertmanagers[].url'
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=up'
curl -s localhost:9000/api/v1/status/tsdb | jq '.data.seriesCountByMetricName[:5]'
curl -XPOST localhost:9000/-/reload           # needs --web.enable-lifecycle

# --- App (3000) ---
curl -s localhost:3000/api/v1/metrics
curl -s localhost:3000/health/ready | jq

# --- Grafana (5001) ---
curl -s localhost:5001/api/health | jq
curl -s -u admin:admin localhost:5001/api/datasources | jq -r '.[] | "\(.name) \(.uid)"'
curl -s -u admin:admin -X POST localhost:5001/api/datasources/uid/prometheus/health | jq

# --- Alertmanager (9093) ---
curl -s localhost:9093/api/v2/status | jq '.config.original' -r | head -20
curl -s localhost:9093/api/v2/alerts | jq -r '.[] | "\(.labels.alertname) \(.status.state)"'

# --- Loki (3100) / Alloy (12345) ---
curl -s localhost:3100/ready
curl -s localhost:3100/loki/api/v1/labels | jq -r '.data[]'
curl -s localhost:12345/-/ready

# --- Config validation. Note --entrypoint: these images' default entrypoint is
#     the server binary, so the bare subcommand form does not work ---
docker run --rm --entrypoint promtool -v "$PWD/prometheus:/p" prom/prometheus check config /p/prometheus.yml
docker run --rm --entrypoint promtool -v "$PWD/prometheus/rules:/r" prom/prometheus check rules /r/alerts.yml
docker run --rm --entrypoint promtool -v "$PWD/prometheus/rules:/r" prom/prometheus test rules /r/alerts_test.yml
docker run --rm --entrypoint amtool -v "$PWD/alertmanager:/a" prom/alertmanager check-config /a/alertmanager.yml
docker run --rm -v "$PWD/loki/local-config.yaml:/c.yaml:ro" grafana/loki:latest -config.file=/c.yaml -verify-config
docker run --rm -v "$PWD/alloy/config.alloy:/c.alloy:ro" grafana/alloy:latest validate /c.alloy
```

## 11. The addresses, one last time

| From | To | Address |
|---|---|---|
| Browser | Prometheus | `localhost:9000` |
| Browser | Grafana | `localhost:5001` |
| Browser | Alertmanager | `localhost:9093` |
| Grafana container | Prometheus | `prometheus:9090` |
| Grafana container | Loki | `loki:3100` |
| Prometheus container | app on host | `host.docker.internal:3000` |
| Prometheus container | app in container | `app:3000` |
| Prometheus container | itself | `localhost:9090` |
| Prometheus container | exporters | `postgres-exporter:9187`, `cadvisor:8080`, `node-exporter:9100` |
| Alloy container | Loki | `loki:3100` |

Published ports are for your browser. Service names and container ports are for container-to-container
traffic. Mixing them up is the single most common error in this entire stack, and it produced two of
the three real failures in this series.

## 12. Glossary

| Term | Meaning |
|---|---|
| **Cardinality** | Number of distinct time series. Label values multiply |
| **Series** | One unique metric-name + label-set combination |
| **Sample** | One value at one timestamp in a series |
| **Scrape** | One HTTP GET to a target's metrics endpoint |
| **Target** | Something Prometheus scrapes |
| **Job** | A named group of targets |
| **Instance** | A single `host:port` within a job |
| **Exporter** | A process translating something else's state into the exposition format |
| **Instant vector** | One value per series at one instant |
| **Range vector** | A window of samples per series. Cannot be graphed directly |
| **Recording rule** | A precomputed query stored as a new series |
| **Alerting rule** | An expression that creates alerts when it returns series |
| **Burn rate** | How fast an error budget is being consumed relative to spending it evenly |
| **SLI / SLO / SLA** | The measurement / the internal target / the external contract |
| **Error budget** | Allowed unreliability: `1 - SLO` |
| **RED** | Rate, Errors, Duration — for request-serving things |
| **USE** | Utilisation, Saturation, Errors — for resources |
| **Stream** | Loki's unit: one unique label set. Equivalent to a series |
| **LogQL** | Loki's query language |
| **TSDB** | Prometheus's local time-series database |
| **WAL** | Write-ahead log, protecting unflushed samples from an unclean shutdown |
| **Staleness** | Prometheus marking a series absent ~5 minutes after it stops appearing |

## See also

- [01 — Why observability](./01-why-observability.md) — RED, USE, cardinality, symptoms vs causes
- [04 — PromQL](./04-promql.md) — the five mistakes, in detail
- [`PENDING.md`](../PENDING.md) — known defects, including the unbounded `sessions`/`auth_tokens` growth that chapter 08 §3 can now see
- [`19-deployment.md`](../19-deployment.md) — where chapter 13 §7's checklist items belong

---

Previous: [13 — Production](./13-production.md) · Back to: [README](./README.md)
