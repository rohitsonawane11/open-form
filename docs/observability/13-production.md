# 13 — Production

## Why

Everything so far assumes a laptop, a private Docker network, and one of everything. Production
breaks three of those assumptions at once, and the gaps it opens are mostly security and capacity
rather than monitoring.

The first section is the one to act on today.

## 1. `/api/v1/metrics` is publicly readable

```ts
// src/modules/prometheus/prometheus.controller.ts
@Public()
@Get()
async getMetrics(@Res() res: Response)
```

`@Public()` opts the route out of the global `JwtAuthGuard`. On a laptop that is harmless. The day
this deploys behind a public hostname, anyone who guesses the path gets:

- **Your complete route inventory.** Every `route` label from chapter 05 — the full API surface,
  including routes not in any documentation.
- **Traffic volumes and patterns.** `http_requests_total` is a business metric: signups per day,
  submissions per hour, whether you are growing.
- **Authentication telemetry.** `auth_attempts_total{outcome="invalid_credentials"}` tells an
  attacker whether their credential stuffing is being noticed.
- **Process intelligence.** Uptime, Node version, memory ceiling, deploy timing. Uptime resetting
  tells someone their request crashed you.

Prometheus cannot log in, which is why the endpoint is public in the first place. Four ways to close
it, roughly in order of preference:

**1. Network isolation — the real answer.** Do not route `/api/v1/metrics` from the internet at all.
Once the app is containerised ([`19-deployment.md`](../19-deployment.md)), Prometheus reaches it over
the Docker network and your reverse proxy simply never exposes the path:

```nginx
location /api/v1/metrics { deny all; }
```

**2. A separate port.** Serve metrics on a second HTTP listener bound to a private interface. The
most robust option, since there is no path to misconfigure, and the usual choice at scale.

**3. Bearer token.** Replace `@Public()` with a guard checking a shared secret, and give Prometheus:

```yaml
# prometheus/prometheus.yml
  - job_name: 'nestjs-open-form'
    metrics_path: /api/v1/metrics
    authorization:
      type: Bearer
      # A FILE, not an inline value — the same secret-handling pattern as
      # chapter 12 §4's api_url_file.
      credentials_file: /etc/prometheus/secrets/metrics_token
```

**4. mTLS.** Correct and rarely worth the operational cost at this size.

Whichever you choose, do it before the first public deploy, and add it to the
`### Production checklist` in `19-deployment.md` — §7 lists the lines.

> The same applies to every other component in this stack. Prometheus itself has no authentication
> whatsoever: anyone reaching port 9090 can query every metric, and with `--web.enable-lifecycle`
> can also reload or **shut it down**. Alertmanager's API can create silences, which is a way to
> disable your monitoring. Grafana is the only component here with a login. None of 9000, 9093,
> 3100 or 12345 should be published on a public host — remove those `ports:` mappings in production
> and reach them through a VPN, an SSH tunnel, or an authenticating proxy.

## 2. Retention and storage

Chapter 02 §6 gave the sizing formula. The production decisions on top:

```
bytes/day = active_series x (86400 / scrape_interval) x ~2 bytes
```

| Setting | Value | Reasoning |
|---|---|---|
| `--storage.tsdb.retention.time` | `30d` | Enough for month-on-month comparison. Longer belongs in remote storage |
| `--storage.tsdb.retention.size` | `~70% of disk` | A hard ceiling so Prometheus deletes data rather than filling the filesystem and taking the host down with it |
| `scrape_interval` | `15s` | Halving to 30s halves storage and doubles how long an incident takes to show up |

The non-obvious one is `retention.size`. Time-based retention alone is a promise about age, not
bytes: a cardinality jump can fill a disk inside a day while every sample is well within
`retention.time`. Set both; whichever triggers first wins.

**Memory is the real constraint, not disk.** Prometheus holds the last two hours of every active
series in RAM. Budget roughly 2–4 KB per active series, which is where the cardinality discipline
from chapter 01 §4 stops being theoretical: 100,000 series is a few hundred megabytes and fine;
10 million is not survivable on any machine you want to pay for.

### Remote write, for retention beyond a month

```yaml
# prometheus/prometheus.yml
remote_write:
  - url: 'https://your-remote-storage/api/v1/write'
    # Drop high-churn series before shipping — you pay per sample ingested on
    # every hosted option, and cAdvisor alone can dominate the bill.
    write_relabel_configs:
      - source_labels: [__name__]
        regex: 'container_.*'
        action: drop
    queue_config:
      # Backpressure behaviour. The default queue drops samples when the remote
      # is slow; these raise the ceiling before that happens.
      capacity: 10000
      max_samples_per_send: 2000
      max_shards: 50
```

Local Prometheus keeps 30 days for fast queries; the remote keeps a year for trends and capacity
planning. Grafana queries both as separate data sources.

## 3. High availability

Prometheus has no clustering. The standard pattern is two identical servers scraping the same
targets:

- Both scrape everything. Both evaluate the same rules. Both send to Alertmanager.
- **Alertmanager deduplicates**, which is the whole reason `external_labels` exists (chapter 02 §5):
  it identifies which server an alert came from so Alertmanager can tell two copies of one alert
  from two genuine alerts.
- Run Alertmanager itself as a cluster of two or three — it gossips silences and notification state
  between peers, so a silence set on one applies to all.
- Queries hit either server. They will disagree slightly, because their scrapes are not synchronised.
  That is expected and does not matter at dashboard resolution.

For a single-instance deployment, accept the gap and make it visible: alert on
`absent(up{job="nestjs-open-form"})` as chapter 12 §3 does, so a dead Prometheus is at least
noticed by something.

## 4. A cardinality budget

Decide the number before you need it, because the conversation during an incident is much worse.

```promql
# Total active series. The number to watch.
prometheus_tsdb_head_series

# Worst offenders by metric name
topk(10, count by (__name__)({__name__=~".+"}))

# Worst offenders by job — which exporter is costing you
topk(10, count by (job)({__name__=~".+"}))

# Series added per second. A step change here is a deploy that shipped a bad
# label, and catching it in the first hour is the difference between a restart
# and a wipe.
rate(prometheus_tsdb_head_series_created_total[5m])
```

Set a budget and alert at 80% of it:

```yaml
      - alert: CardinalityBudgetExceeded
        expr: prometheus_tsdb_head_series > 800000
        for: 30m
        labels:
          severity: warning
        annotations:
          summary: "{{ $value }} active series — approaching the 1M budget"
          description: "Find it with: topk(10, count by (__name__)({__name__=~\".+\"}))"
```

### The review checklist for any new metric

- [ ] Can I write down every value each label will ever take?
- [ ] Is any label a UUID, email, IP, URL, session id, or error message?
- [ ] `labels x buckets` — what is the series count, written out?
- [ ] Is this a monitoring question, or a product question a SQL query answers better?
- [ ] Will this metric still be read in six months, or is it being added because it is easy?

The last one removes more metrics than the rest combined.

## 5. SLOs and error budgets

An SLO turns "is it working" into a number you can be accountable to.

```
SLI  — the measurement:  successful requests / total requests
SLO  — the target:       99.9% over 30 days
Error budget — the room: 0.1% of 30 days = 43 minutes of downtime
```

The error budget is what makes this useful. 99.9% is not "do not break things"; it is "you may break
things for 43 minutes this month". Budget remaining is the input to a shipping decision — plenty
left, ship; exhausted, stop and fix reliability.

```yaml
# prometheus/rules/slo.yml
groups:
  - name: slo
    interval: 30s
    rules:
      # Recording rules at several windows, because the burn-rate alerts in §6
      # each need two of them and recomputing on every evaluation is wasteful.
      - record: job:slo_errors:ratio_rate5m
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[5m]))
            / clamp_min(sum(rate(http_requests_total[5m])), 0.001)
      - record: job:slo_errors:ratio_rate1h
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[1h]))
            / clamp_min(sum(rate(http_requests_total[1h])), 0.001)
      - record: job:slo_errors:ratio_rate6h
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[6h]))
            / clamp_min(sum(rate(http_requests_total[6h])), 0.001)
      - record: job:slo_errors:ratio_rate3d
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[3d]))
            / clamp_min(sum(rate(http_requests_total[3d])), 0.001)
```

Note that 4xx is excluded from the numerator. A 422 from answer validation is the API working
correctly on a bad request, and counting it against your availability makes the number meaningless.

## 6. Multi-window burn-rate alerts

The upgrade on chapter 12's fixed-threshold alert, and the current standard practice.

**Burn rate** is how fast you are consuming the error budget relative to spending it evenly. A rate
of 1 exhausts the budget exactly at the period's end. A rate of 14.4 exhausts a 30-day budget in
roughly two days.

Two windows per alert: a long one establishing the problem is real, and a short one confirming it is
still happening. Both must be above threshold. The short window is what makes the alert **resolve
quickly** after a fix, instead of staying lit for hours because the long window still includes the
incident.

```yaml
  - name: slo-burn
    rules:
      # Fast burn: 2% of a 30-day budget in one hour. Page immediately.
      - alert: ErrorBudgetBurnFast
        expr: |
          job:slo_errors:ratio_rate1h > (14.4 * 0.001)
          and
          job:slo_errors:ratio_rate5m > (14.4 * 0.001)
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "Burning error budget 14x too fast — 30-day budget gone in ~2 days"

      # Slow burn: 10% of the budget in three days. A ticket, not a page — it
      # matters and nobody needs to be woken for it.
      - alert: ErrorBudgetBurnSlow
        expr: |
          job:slo_errors:ratio_rate3d > (1 * 0.001)
          and
          job:slo_errors:ratio_rate6h > (1 * 0.001)
        for: 1h
        labels:
          severity: warning
        annotations:
          summary: "Error budget will be exhausted before the period ends"
```

Why this beats `error_ratio > 0.05`:

- **A small, sustained error rate is caught.** 0.5% errors never trips a 5% threshold and burns your
  entire monthly budget in six days.
- **A brief spike does not page.** 20% errors for ninety seconds is survivable and the short window
  clears.
- **Severity follows consequence.** Fast burn interrupts; slow burn files a ticket.

> `0.001` is `1 - 0.999`, your SLO's error allowance. Change the SLO and every threshold here moves
> with it — which is why it appears as `14.4 * 0.001` rather than the computed `0.0144`.

## 7. The production checklist

Lines to add to `### Production checklist` in [`19-deployment.md`](../19-deployment.md), which
currently has no monitoring entries at all:

```markdown
- [ ] `/api/v1/metrics` is not reachable from the internet (chapter 13 §1)
- [ ] Prometheus, Alertmanager, Loki and Alloy ports are not published publicly
- [ ] Grafana admin password set via env, not `admin`
- [ ] `--storage.tsdb.retention.time` and `.size` both set
- [ ] Alertmanager has a receiver that reaches a human, verified with a test alert
- [ ] `absent(up{job="nestjs-open-form"})` alert exists — a dead target is noticed
- [ ] Every alert has a runbook_url
- [ ] A cardinality budget is set and alerted on at 80%
- [ ] Dashboards are provisioned from the repo, not stored only in the volume
- [ ] Log redaction verified after extending pino's `redact` paths (chapter 11, Verify step 8)
- [ ] Images pinned to versions, not `:latest`
- [ ] Database pool `max` configured explicitly (chapter 06 §1)
```

## 8. Runbooks

`runbook_url` in chapter 12 is only as useful as what it points at. A runbook does not need to be
long — four headings is enough:

```markdown
## HighErrorRate

**What it means.** More than 5% of requests returned 5xx for 5+ minutes.

**Check, in order.**
1. RED dashboard — is it one route or all of them?
2. `{container="open-form-api", level="error"}` in Loki for the error text
3. Pool saturation panel — queued connections?
4. Uptime panel — is the process restarting?

**Likely causes.** A bad deploy (check the restart annotation); a migration holding
locks; database unreachable; pool exhausted by slow queries.

**Mitigation.** Roll back if a deploy correlates. If pool-related, raise
`extra.max` and restart.
```

Write it the first time an alert fires. That is when you know what you actually checked, and the
version written then is worth more than one written in advance.

## Verify

```bash
# 1. The exposure problem is real — confirm what an unauthenticated caller sees
curl -s localhost:3000/api/v1/metrics | grep -E 'route=|auth_attempts' | head -5
# expected: your route inventory and auth telemetry, with no credentials
#           presented. On a public host this is what the internet sees

# 2. SLO and burn-rate rules parse, then prove they evaluate
docker run --rm --entrypoint promtool -v "$PWD/prometheus/rules:/rules" prom/prometheus check rules /rules/slo.yml
# expected: SUCCESS, 4 recording rules + 2 alerting rules

# 3. Recording rules are producing series. They appear only AFTER one
#    evaluation_interval — an empty result here usually means "wait 30 seconds"
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=job:slo_errors:ratio_rate5m' | jq -r '.data.result[0].value[1]'
# expected: a small number, likely 0

# 4. Current cardinality against the budget
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=prometheus_tsdb_head_series' | jq -r '.data.result[0].value[1]'
# expected: thousands, not hundreds of thousands

# 5. Where the series actually are
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=topk(5, count by (job)({__name__=~".+"}))' | jq -r '.data.result[] | "\(.metric.job) \(.value[1])"'
# expected: cadvisor largest if enabled, then node, then your app

# 6. How much disk Prometheus is using
curl -sG localhost:9000/api/v1/query --data-urlencode 'query=prometheus_tsdb_storage_blocks_bytes' | jq -r '.data.result[0].value[1]'
# expected: a few MB. Compare against the §2 formula to sanity-check your
#           retention sizing before you rely on it

# 7. Secrets are not committed. Run before every push
git grep -nE 'hooks\.slack\.com|Bearer [A-Za-z0-9._-]{20,}' -- . ':!docs' || echo "clean"
# expected: clean
```

Step 1 is the one to run now. Seeing your own route inventory and login telemetry come back from an
unauthenticated request is more persuasive than this section's argument for fixing it.

## If you skip this

The monitoring stack becomes the least protected part of your deployment: a public metrics endpoint
enumerating your API and reporting your traffic, an unauthenticated Prometheus that can be shut down
over HTTP, and an Alertmanager whose API can silence your alerts. And with no retention ceiling, the
first cardinality mistake fills the disk — which takes down the application that shares it.

---

Previous: [12 — Alerting](./12-alerting.md) · Next: [14 — Troubleshooting & reference](./14-troubleshooting.md)
