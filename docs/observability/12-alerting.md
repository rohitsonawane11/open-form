# 12 — Alerting

## Why

Everything so far is passive. A dashboard only works if somebody is looking at it, and nobody is
looking at 3am. Alerting is the part that wakes someone, and it is also the part most often done
badly — a channel full of alerts nobody reads is strictly worse than no alerting, because it
provides the feeling of coverage without any.

This chapter builds four alerts. Four is not a starting point to expand from; it is close to the
right number.

## 1. The split: Prometheus evaluates, Alertmanager routes

Two components with cleanly separated jobs, and knowing which does what saves hours of looking in
the wrong place.

**Prometheus** evaluates rules on `evaluation_interval` and holds alert state. It knows an alert is
firing. It has no idea who you are or how to reach you.

**Alertmanager** receives firing alerts and decides what happens: grouping related ones into a
single notification, suppressing some while others are active, silencing during maintenance,
deduplicating across Prometheus replicas, and delivering to a receiver.

The practical consequence: *"the alert fired but nobody was notified"* is an Alertmanager problem.
*"nothing fired"* is a Prometheus rule problem. Check Prometheus's `/alerts` page first — it tells
you which of the two you are debugging.

### Alert state

| State | Meaning |
|---|---|
| **Inactive** | The expression returns nothing |
| **Pending** | The expression is true, but `for:` has not yet elapsed |
| **Firing** | True continuously for longer than `for:`, and sent to Alertmanager |

`for:` is what makes alerting usable. Without it, a single scrape in which latency spiked pages
someone. With `for: 5m`, the condition must hold across roughly 20 consecutive evaluations. An alert
with no `for:` is a decision to be woken by noise.

> `for:` resets completely if the expression goes false for even one evaluation. A condition
> flapping either side of the threshold may never fire at all. That is usually correct — flapping is
> rarely an emergency — but it is why a known-bad service can sit in Pending indefinitely.

## 2. Rule file syntax

```yaml
# prometheus/rules/alerts.yml
groups:
  - name: api-availability
    # Overrides the global evaluation_interval for this group. Rules within one
    # group run sequentially in order; separate groups run independently.
    interval: 15s
    rules:
      - alert: HighErrorRate
        # The expression. If it returns ANY series, the alert is active — one
        # alert instance per returned series, each with that series' labels.
        # This is why aggregating away `instance` changes how many alerts you
        # get, not just what they say.
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[5m]))
            / clamp_min(sum(rate(http_requests_total[5m])), 0.001)
            > 0.05
        for: 5m
        labels:
          # Labels are for ROUTING. Alertmanager matches on these to decide who
          # gets told. Keep them to a small, fixed vocabulary — they are not
          # documentation.
          severity: critical
          team: backend
        annotations:
          # Annotations are for HUMANS. Free text, templated, never matched on.
          # Go templating: .Value is the expression's result, .Labels its labels.
          summary: "5xx error ratio above 5% ({{ $value | humanizePercentage }})"
          description: >
            The API is returning server errors for more than 5% of requests.
            Check the RED dashboard, then Loki for the error lines.
          # A runbook link is the difference between an alert someone can act on
          # and an alert someone forwards to you. Even one sentence helps.
          runbook_url: "https://github.com/your-org/open-form/blob/main/docs/observability/14-troubleshooting.md"
          dashboard_url: "http://localhost:5001/d/api-red"
```

`labels` route, `annotations` inform. Putting detail in a label makes it part of the alert's
identity, so a changing value creates a *new* alert and resolves the old one — which is how you get
the same incident paging you repeatedly.

## 3. The four alerts

```yaml
# prometheus/rules/alerts.yml
groups:
  - name: api-availability
    interval: 15s
    rules:
      # ------------------------------------------------------------------
      # 1. Errors. The most direct statement of "users are seeing failures".
      # ------------------------------------------------------------------
      - alert: HighErrorRate
        expr: |
          sum(rate(http_requests_total{status_code=~"5.."}[5m]))
            / clamp_min(sum(rate(http_requests_total[5m])), 0.001)
            > 0.05
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "5xx ratio above 5% ({{ $value | humanizePercentage }})"

      # ------------------------------------------------------------------
      # 2. Latency. Catches the outage that returns 200 and is therefore
      #    invisible to alert 1 — a deploy that made everything 10x slower.
      # ------------------------------------------------------------------
      - alert: HighLatency
        expr: |
          histogram_quantile(0.99,
            sum by (le) (rate(http_request_duration_seconds_bucket[5m]))
          ) > 1
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "p99 latency above 1s ({{ $value | humanizeDuration }})"

      # ------------------------------------------------------------------
      # 3. Event loop lag. Chapter 07 §2: the cause behind latency that no
      #    other metric explains. Included despite being a cause rather than a
      #    symptom, because it is specific, actionable, and never ambiguous —
      #    sustained lag is always a bug.
      # ------------------------------------------------------------------
      - alert: EventLoopBlocked
        expr: nodejs_eventloop_lag_p99_seconds > 0.1
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Event loop lag p99 at {{ $value | humanizeDuration }}"
          description: >
            Synchronous work is blocking the loop. Likely candidates: a large
            CSV export, JSON parsing of a near-limit body, or answer validation
            on an oversized schema.

      # ------------------------------------------------------------------
      # 4. Pool saturation. Chapter 06 §1. Fires BEFORE latency does, which is
      #    what makes it worth having alongside alert 2 rather than redundant
      #    with it.
      # ------------------------------------------------------------------
      - alert: DatabasePoolSaturated
        expr: db_pool_connections_waiting > 0
        for: 2m
        labels:
          severity: warning
        annotations:
          summary: "{{ $value }} requests queued for a database connection"
          description: >
            Every endpoint will slow down together. Either queries have become
            slow, or `extra.max` in data-source.options.ts is too small for
            current concurrency.

  - name: meta
    rules:
      # ------------------------------------------------------------------
      # The alerts about the monitoring itself. Chapter 04 §7.5: an absent
      # metric makes every other alert here silently un-fireable, so these two
      # protect all four above.
      # ------------------------------------------------------------------
      - alert: TargetDown
        expr: up == 0
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "{{ $labels.job }} target {{ $labels.instance }} is down"

      - alert: AppMetricsMissing
        # `up == 0` cannot fire if the target was REMOVED from the config or
        # never discovered — there is no series to be zero. absent() is the only
        # thing that catches that.
        expr: absent(up{job="nestjs-open-form"})
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "No metrics from the API job at all — check prometheus.yml"
```

### Why there is no CPU or memory alert

Deliberate, and the most important design decision in this file.

Chapter 01 §5 is the argument; the concrete version for this app: Node holds memory high because V8
collects lazily, so a memory alert fires constantly while nothing is wrong. CPU spikes during every
CSV export, which is the system working correctly. Neither tells you a user is affected, and both
train you to dismiss notifications.

If memory genuinely leaks, latency and error rate eventually move and alerts 1 and 2 catch it. If
CPU genuinely saturates, latency moves and alert 2 catches it. The symptom alerts cover the cases
that matter; the cause metrics stay on the dashboard where they explain rather than interrupt.

## 4. Alertmanager

```yaml
# docker-compose.yml
  alertmanager:
    image: prom/alertmanager:latest
    container_name: alertmanager
    restart: unless-stopped
    ports:
      - "9093:9093"
    volumes:
      - ./alertmanager:/etc/alertmanager
      # The webhook URL, one line, no trailing newline issues — git-ignored.
      # `printf '%s' "$SLACK_WEBHOOK_URL" > alertmanager/secrets/slack_url`
      - ./alertmanager/secrets:/etc/alertmanager/secrets:ro
      - alertmanager-data:/alertmanager

volumes:
  alertmanager-data:
```

```yaml
# alertmanager/alertmanager.yml
global:
  resolve_timeout: 5m

# The routing tree. An alert enters at the root and walks down, taking the FIRST
# matching child route — unless that route sets `continue: true`.
route:
  # Group alerts sharing these label values into ONE notification. `alertname`
  # plus `severity` means a deploy that breaks three things sends one message
  # about three alerts rather than three messages.
  group_by: ['alertname', 'severity']
  # Wait this long after the first alert in a new group before sending, so
  # related alerts arriving within seconds of each other batch together.
  group_wait: 30s
  # Then, if new alerts join an existing group, wait this long before sending an
  # update.
  group_interval: 5m
  # Re-send a still-firing alert this often. Long enough not to be noise, short
  # enough that an unacknowledged outage is not forgotten. 4h is the common
  # choice; the trade-off is entirely about your acknowledgement habits.
  repeat_interval: 4h
  receiver: 'default'

  routes:
    # Critical goes somewhere that interrupts a human, with a much shorter
    # repeat interval.
    - matchers:
        - severity = "critical"
      receiver: 'critical'
      repeat_interval: 1h

    # Warnings go somewhere passive. A warning that pages is a warning
    # mislabelled.
    - matchers:
        - severity = "warning"
      receiver: 'default'

# Suppress one alert while another is firing. This is the feature that turns a
# cascade into a single notification.
inhibit_rules:
  # If the target is down, EVERY other alert about it is a consequence —
  # including the two meta alerts. Suppress them and send one cause.
  - source_matchers:
      - alertname = "TargetDown"
    target_matchers:
      - severity =~ "warning|critical"
    # Only inhibit alerts sharing these labels, so a down target in one job does
    # not silence a genuine problem in another.
    equal: ['job']

  # A critical and a warning for the same alertname: send only the critical.
  - source_matchers:
      - severity = "critical"
    target_matchers:
      - severity = "warning"
    equal: ['alertname']

receivers:
  - name: 'default'
    # A receiver with no integrations silently drops everything. Useful as a
    # deliberate null route; a silent failure if you meant to configure one.
    webhook_configs:
      - url: 'http://host.docker.internal:5678/alerts'
        send_resolved: true

  - name: 'critical'
    # Slack, as the common case.
    #
    # Note `api_url_file`, NOT `api_url: '${SLACK_WEBHOOK_URL}'`. Alertmanager
    # does no environment-variable interpolation in its config at all — unlike
    # Grafana provisioning, which does. A ${VAR} here is passed through
    # literally and `amtool check-config` rejects it with
    # `unsupported scheme "" for URL`, which is a confusing way to learn this.
    #
    # The *_file suffix is the supported pattern for every secret in this file:
    # mount the secret and point at the path, so the webhook never enters git.
    slack_configs:
      - api_url_file: '/etc/alertmanager/secrets/slack_url'
        channel: '#alerts'
        title: '{{ .CommonAnnotations.summary }}'
        # .Alerts is every alert in the group — iterate rather than assuming one.
        text: >-
          {{ range .Alerts }}*{{ .Labels.alertname }}*
          {{ .Annotations.description }}
          {{ if .Annotations.runbook_url }}<{{ .Annotations.runbook_url }}|Runbook>{{ end }}
          {{ end }}
        send_resolved: true
```

Wire the rules and Alertmanager into Prometheus — the `alerting` and `rule_files` blocks from
chapter 02 §5, which have been sitting unused:

```yaml
# prometheus/prometheus.yml
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager:9093']

rule_files:
  - '/etc/prometheus/rules/*.yml'
```

## 5. Silences

A silence suppresses matching alerts for a fixed window. Use one before planned work; it is the
difference between maintenance and a false incident.

```bash
# Silence everything for the API job for two hours
amtool --alertmanager.url=http://localhost:9093 silence add \
  job=nestjs-open-form --duration=2h --comment="migration 1794662911617"

amtool --alertmanager.url=http://localhost:9093 silence query
amtool --alertmanager.url=http://localhost:9093 silence expire <id>
```

> Silences expire; muting a channel does not. That difference is the entire argument for using them.
> A silence that ends in two hours cannot be the reason nobody noticed an outage in March.

## 6. Testing rules without waiting for an outage

`promtool` runs unit tests against rule files, using synthetic time series. This is the only way to
know an alert works before it needs to.

```yaml
# prometheus/rules/alerts_test.yml
rule_files:
  - alerts.yml

# Must match the evaluation_interval the rules will really run at.
evaluation_interval: 15s

tests:
  - interval: 15s
    input_series:
      # A series notation: `0+1x40` means start at 0, add 1 every interval, 40
      # times. These two produce a steady 50% error ratio — well above the 5%
      # threshold.
      - series: 'http_requests_total{status_code="500"}'
        values: '0+1x40'
      - series: 'http_requests_total{status_code="200"}'
        values: '0+1x40'

    alert_rule_test:
      # At 10 minutes the alert should be firing: the ratio has been above
      # threshold for longer than `for: 5m`.
      - eval_time: 10m
        alertname: HighErrorRate
        exp_alerts:
          - exp_labels:
              severity: critical
            exp_annotations:
              summary: "5xx ratio above 5% (50%)"

      # At 2 minutes it must NOT be firing yet — this assertion is what proves
      # `for:` works, and it is the half people omit.
      - eval_time: 2m
        alertname: HighErrorRate
        exp_alerts: []
```

```bash
docker run --rm -v "$PWD/prometheus/rules:/rules" prom/prometheus \
  promtool test rules /rules/alerts_test.yml
```

## 7. What makes an alert good

A checklist to apply before adding a fifth:

- [ ] **A human must act.** If the response is "watch it", it is a dashboard line.
- [ ] **It describes a symptom** a user could notice, or a cause so specific it is always a bug.
- [ ] **It has a `for:`** proportional to how long you would tolerate the condition.
- [ ] **The summary says what is wrong**, not which query fired.
- [ ] **A runbook link**, even if it is one sentence.
- [ ] **Severity routes correctly** — critical interrupts, warning does not.
- [ ] **You have tested it fires**, with `promtool test rules`.
- [ ] **You have considered what suppresses it** when a bigger thing is already firing.

The honest test: *if this fired right now, at 3am, would I be glad it woke me?* Anything that fails
it belongs on a dashboard.

## Verify

```bash
# 1. Rules parse. Do this before every reload
docker run --rm --entrypoint promtool -v "$PWD/prometheus/rules:/rules" prom/prometheus check rules /rules/alerts.yml
# expected: SUCCESS, N rules found

# 2. The unit tests pass — the only real proof an alert works
docker run --rm --entrypoint promtool -v "$PWD/prometheus/rules:/rules" prom/prometheus test rules /rules/alerts_test.yml
# expected: SUCCESS

# 3. Prometheus loaded them. A rule file that fails to load leaves the OLD rules
#    running, so "it parsed" is not the same as "it is live"
curl -s localhost:9000/api/v1/rules | jq -r '.data.groups[] | "\(.name): \(.rules | length) rules"'
# expected: api-availability: 4 rules, meta: 2 rules

# 4. Current alert states
curl -s localhost:9000/api/v1/alerts | jq -r '.data.alerts[] | "\(.labels.alertname) \(.state)"'
# expected: nothing, or AppMetricsMissing if the app is not running

# 5. Alertmanager config is valid and loaded
docker run --rm --entrypoint amtool -v "$PWD/alertmanager:/etc/alertmanager" prom/alertmanager check-config /etc/alertmanager/alertmanager.yml
# expected: SUCCESS, with the receiver and route counts

# 6. Prometheus can actually reach Alertmanager. A firing alert goes nowhere if
#    this is wrong, and nothing in the UI says so
curl -s localhost:9000/api/v1/alertmanagers | jq -r '.data.activeAlertmanagers[].url'
# expected: http://alertmanager:9093/api/v2/alerts

# 7. Force an alert end to end. Stop the app and wait out `for: 5m`
#    This is the one test that proves the whole chain: rule -> Prometheus ->
#    Alertmanager -> receiver
# (stop your `pnpm start:dev`)
sleep 360
curl -s localhost:9093/api/v2/alerts | jq -r '.[] | "\(.labels.alertname) \(.status.state)"'
# expected: TargetDown active, and AppMetricsMissing inhibited by it if the
#           inhibit rule in §4 is working

# 8. Send a synthetic alert straight to Alertmanager, bypassing Prometheus.
#    This isolates "is my receiver configured" from "is my rule correct"
curl -s -XPOST localhost:9093/api/v2/alerts -H 'content-type: application/json' -d '[{
  "labels": {"alertname":"SmokeTest","severity":"warning"},
  "annotations": {"summary":"ignore me"}
}]'
# expected: your receiver gets a notification within group_wait (30s)
```

Step 8 is the one to keep. Most "the alert did not reach Slack" problems are receiver
configuration, and this isolates it in ten seconds instead of waiting for a real alert.

## If you skip this

Everything built so far only works while someone is watching it. The dashboards will be correct, the
metrics complete, and the first outage will still be reported by a user — because at 3am the
dashboard is a screen nobody is looking at.

---

Previous: [11 — Loki & logs](./11-loki-and-logs.md) · Next: [13 — Production](./13-production.md)
