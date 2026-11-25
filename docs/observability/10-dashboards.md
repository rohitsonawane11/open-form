# 10 — Building dashboards

## Why

A dashboard is not a collection of every metric you have. It is an argument about what to look at
first, and its job is to answer "is it broken, and where" in the thirty seconds before you start
reading logs. Most dashboards fail at this by showing everything, which shows nothing.

This chapter builds one panel by hand so you know what the JSON means, then commits the whole thing
as a file.

## 1. Build the first panel by hand

Do this once in the UI. Reading dashboard JSON without having built a panel is like reading a diff
of a file you have not opened.

1. Open `http://localhost:5001`, log in, **Dashboards → New → New dashboard → Add visualisation**,
   and pick the `Prometheus` data source.
2. The query editor opens in **Builder** mode. Click **Code** — builder mode hides the structure
   you are trying to learn.
3. Enter:

   ```promql
   sum by (route) (rate(http_requests_total[$__rate_interval]))
   ```

4. In **Options → Legend**, set the format to `{{route}}`. Without this, each series is labelled
   with its full label set, which is unreadable at four or more series.
5. On the right: **Title** `Request rate by route`, and under **Standard options → Unit**, choose
   *Throughput → requests/sec (reqps)*.
6. **Apply**, then **Save dashboard** — name it `API — RED`.

Then click the panel title → **Edit → Panel JSON**. Everything you just clicked is in there. That
mapping — UI control to JSON field — is the whole point of the exercise, and it is why §6's export
workflow makes sense afterwards.

## 2. `$__rate_interval`

The one Grafana-specific thing in that query, and it solves a real problem.

A literal `[5m]` is wrong at two different zoom levels. Zoom into a 5-minute window and a 5-minute
rate window covers the entire visible range, flattening everything. Zoom out to 7 days and Grafana
asks for a point every few minutes, so a 5m window still works but wastes resolution.

Grafana substitutes variables at query time:

| Variable | Value | Use |
|---|---|---|
| `$__rate_interval` | `max(4 x scrape_interval, $__interval + scrape_interval)` | **Always, inside `rate()`** |
| `$__interval` | Time range ÷ panel pixel width | Rarely directly |
| `$__range` | The whole visible range | `increase(x[$__range])` for a total |

`$__rate_interval` is built to satisfy chapter 04 §3's rule — at least four scrape intervals —
automatically, at every zoom level. It is why `timeInterval: "15s"` in chapter 09 §4 has to match
Prometheus's actual `scrape_interval`: Grafana computes this from that number, and a wrong value
produces windows too short for the data, which shows up as a graph that gaps when you zoom in.

**Rule: inside `rate()`, `increase()` or any range selector in a Grafana panel, use
`$__rate_interval`.** A literal window is for alert rules, where there is no zoom level.

## 3. The panels, and what each is for

The dashboard is four rows. Nothing below the fold on a laptop in the first row.

### Row 1 — RED (is it broken?)

```promql
# Request rate by route. Shape matters more than value: a cliff is an outage,
# a step is a deploy or a traffic shift.
sum by (route) (rate(http_requests_total[$__rate_interval]))

# Error ratio. A RATIO, not a count — 50 errors/sec is fine at 50,000 rps and
# catastrophic at 51. Thresholds: 0.01 amber, 0.05 red. Unit: Percent (0.0-1.0).
sum(rate(http_requests_total{status_code=~"5.."}[$__rate_interval]))
  / clamp_min(sum(rate(http_requests_total[$__rate_interval])), 0.001)

# Latency, three quantiles on one panel. p50 tells you the typical experience,
# p95 the complaint threshold, p99 the tail. All three, because p99 alone makes
# everything look broken and p50 alone makes everything look fine.
histogram_quantile(0.50, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))
histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))

# Status code mix, stacked. Reading 4xx against 5xx separates "clients are
# sending rubbish" from "we are broken", which look identical in an error count.
sum by (status_code) (rate(http_requests_total[$__rate_interval]))
```

### Row 2 — Runtime (is the process healthy?)

From chapter 07 §6: event loop lag p99, heap used against RSS, CPU rate, and uptime.

### Row 3 — Database (is the dependency healthy?)

```promql
db_pool_connections_waiting                                    # the saturation signal
db_pool_connections_total / db_pool_connections_max            # utilisation
sum by (state) (pg_stat_activity_count)                        # from chapter 08
rate(pg_stat_database_deadlocks[$__rate_interval])             # should be flat zero
```

### Row 4 — Domain (is the product working?)

```promql
sum by (outcome) (rate(form_submissions_total[$__rate_interval]))
sum by (outcome) (rate(auth_attempts_total[$__rate_interval]))
active_sessions
```

## 4. Panel types, and when each lies

| Type | Use for | How it misleads |
|---|---|---|
| **Time series** | Almost everything | Nothing much — this is the default for a reason |
| **Stat** | One current number: uptime, active sessions | Hides the trend entirely. A stat showing 0.4% errors looks fine whether it has been flat for a week or climbed from 0.01% in ten minutes |
| **Gauge** | A value against a known maximum: pool utilisation | Needs a real maximum. Without one the colours are arbitrary decoration |
| **Bar gauge** | Comparing a handful of labels now | Useless over time, and unreadable past ~10 series |
| **Heatmap** | A latency *distribution* over time, straight from histogram buckets | Hard to read until you are used to it — but it shows bimodality, which percentiles cannot. Two separate latency populations (cache hit and cache miss) show as two bands, and appear in p95 as a single meaningless middle value |
| **Table** | Instant snapshots, top-N lists | Not a trend |
| **Pie** | Nothing | Humans compare angles badly. A bar gauge is better in every case |

The recurring mistake is **stacking a latency graph**. Stacking implies the parts sum to the whole,
which is true for request rates by status code and false for percentiles — a stacked p50/p95/p99
shows p50+p95+p99 at the top, a number with no meaning.

## 5. Template variables

Variables turn one dashboard into many. Add via **Dashboard settings → Variables**.

```promql
# A `route` variable, of type Query. Grafana offers label_values() as a helper
# for exactly this.
label_values(http_requests_total, route)
```

Then use it in a panel:

```promql
# `=~` and `$route` with "Include All" enabled: Grafana expands a multi-select
# into a regex alternation, so the matcher must be a regex matcher. With `=`
# the All option silently matches nothing.
sum by (route) (rate(http_requests_total{route=~"$route"}[$__rate_interval]))
```

Variables worth having here: `route`, and `instance` for the day you run more than one replica.
Variables worth avoiding: anything with hundreds of values, since the dropdown itself becomes a
Prometheus query over every series.

> A variable is populated from **what exists in the TSDB**, not from your code. A route with no
> traffic in the dashboard's time range does not appear, which is correct and occasionally
> surprising: an endpoint that is completely broken and returning nothing can vanish from the
> dropdown entirely.

## 6. Export and commit

The workflow, in full:

1. Build and arrange in the UI until it is right.
2. **Dashboard settings → JSON Model**, or **Share → Export → Export for sharing externally**.
3. Save to `grafana/dashboards/api-red.json`.
4. Commit. Chapter 09's provider picks it up within ten seconds.

Three edits to make to any exported JSON before committing:

```jsonc
{
  // Remove the auto-assigned numeric `id`. It belongs to one Grafana database
  // and collides when the file is loaded elsewhere.
  "id": null,
  // Keep `uid` stable and human-chosen: it is the permalink. Changing it breaks
  // every bookmark and every alert annotation pointing at this dashboard.
  "uid": "api-red",
  // Export-for-sharing rewrites the datasource into a ${DS_PROMETHEUS} input
  // placeholder that provisioning cannot resolve. Replace with the literal uid
  // pinned in chapter 09 §4 — namespaced, never the bare "prometheus", which
  // collides with any datasource of that NAME (chapter 09 §7).
  "panels": [{ "datasource": { "type": "prometheus", "uid": "openform-prometheus" } }]
}
```

A minimal, valid dashboard — enough to provision and extend:

```json
{
  "uid": "api-red",
  "title": "API — RED",
  "tags": ["open-form", "red"],
  "timezone": "browser",
  "schemaVersion": 39,
  "version": 1,
  "refresh": "30s",
  "time": { "from": "now-6h", "to": "now" },
  "templating": {
    "list": [
      {
        "name": "route",
        "type": "query",
        "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
        "query": "label_values(http_requests_total, route)",
        "refresh": 2,
        "includeAll": true,
        "multi": true
      }
    ]
  },
  "panels": [
    {
      "id": 1,
      "type": "timeseries",
      "title": "Request rate by route",
      "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 0 },
      "fieldConfig": {
        "defaults": { "unit": "reqps", "custom": { "fillOpacity": 10 } },
        "overrides": []
      },
      "targets": [
        {
          "refId": "A",
          "expr": "sum by (route) (rate(http_requests_total{route=~\"$route\"}[$__rate_interval]))",
          "legendFormat": "{{route}}"
        }
      ]
    },
    {
      "id": 2,
      "type": "timeseries",
      "title": "Error ratio (5xx)",
      "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 0 },
      "fieldConfig": {
        "defaults": {
          "unit": "percentunit",
          "min": 0,
          "thresholds": {
            "mode": "absolute",
            "steps": [
              { "color": "green", "value": null },
              { "color": "orange", "value": 0.01 },
              { "color": "red", "value": 0.05 }
            ]
          }
        },
        "overrides": []
      },
      "targets": [
        {
          "refId": "A",
          "expr": "sum(rate(http_requests_total{status_code=~\"5..\"}[$__rate_interval])) / clamp_min(sum(rate(http_requests_total[$__rate_interval])), 0.001)",
          "legendFormat": "5xx ratio"
        }
      ]
    },
    {
      "id": 3,
      "type": "timeseries",
      "title": "Latency quantiles",
      "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 8 },
      "fieldConfig": {
        "defaults": { "unit": "s", "custom": { "fillOpacity": 0 } },
        "overrides": []
      },
      "targets": [
        {
          "refId": "A",
          "expr": "histogram_quantile(0.50, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))",
          "legendFormat": "p50"
        },
        {
          "refId": "B",
          "expr": "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))",
          "legendFormat": "p95"
        },
        {
          "refId": "C",
          "expr": "histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))",
          "legendFormat": "p99"
        }
      ]
    },
    {
      "id": 4,
      "type": "timeseries",
      "title": "Event loop lag p99",
      "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 8 },
      "fieldConfig": {
        "defaults": {
          "unit": "s",
          "thresholds": {
            "mode": "absolute",
            "steps": [
              { "color": "green", "value": null },
              { "color": "orange", "value": 0.05 },
              { "color": "red", "value": 0.1 }
            ]
          }
        },
        "overrides": []
      },
      "targets": [
        { "refId": "A", "expr": "nodejs_eventloop_lag_p99_seconds", "legendFormat": "p99 lag" }
      ]
    }
  ]
}
```

`gridPos` is a 24-column grid: `w: 12` is half width, `x`/`y` place it, `h` is in grid rows of
roughly 30px. Two panels at `y: 0` sit side by side; `y: 8` starts the next row.

## 7. Annotations

Overlay events on every panel, so a graph shows *what changed* rather than only *that something
changed*.

```json
{
  "annotations": {
    "list": [
      {
        "name": "Restarts",
        "datasource": { "type": "prometheus", "uid": "openform-prometheus" },
        "enable": true,
        "iconColor": "red",
        "expr": "changes(process_start_time_seconds[$__rate_interval]) > 0",
        "titleFormat": "Process restart"
      }
    ]
  }
}
```

A restart annotation is the highest-value one to add first. Half of all "the graph looks strange"
questions are answered by a vertical line showing the process restarted at that moment.

## 8. Dashboard design

What separates a dashboard that gets used from one that gets ignored:

- **One screen, no scrolling, for the top row.** If triage requires scrolling, triage does not happen.
- **Top to bottom is symptom to cause.** RED first, because that is what the user feels. Runtime and
  database below, because those explain it. Reading downwards should feel like narrowing a diagnosis.
- **Units on every panel.** An unlabelled `0.087` is ambiguous in a way that `87 ms` is not.
- **Thresholds only where a number has a real meaning.** Colour on the error ratio, yes. Colour on
  request rate, no — there is no such thing as a bad request rate.
- **One dashboard per question, not per team.** "API health" and "Database internals" are two
  dashboards; "Backend" is forty panels nobody reads.
- **Link them.** Chapter 12's alert annotations carry a dashboard URL, which is how an alert at 3am
  becomes a graph in one click.

## Verify

```bash
# 1. The JSON is valid, and has the three fields that matter
python3 -c "
import json; d=json.load(open('grafana/dashboards/api-red.json'))
assert d['uid']=='api-red', 'uid must be stable'
assert d.get('id') is None, 'strip the numeric id before committing'
for p in d['panels']:
    assert p['datasource']['uid']=='prometheus', f\"panel {p['id']} has an unresolved datasource\"
print('ok —', len(d['panels']), 'panels')"
# expected: ok — 4 panels

# 2. Grafana picked it up without a restart. Wait out updateIntervalSeconds
sleep 12
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" localhost:5001/api/search?query=RED | jq -r '.[] | "\(.title) \(.uid) \(.folderTitle)"'
# expected: API — RED  api-red  OpenForms

# 3. Provisioning errors are log-only — a malformed panel is dropped silently
docker logs grafana 2>&1 | grep -i 'dashboard' | tail -5
# expected: no error lines

# 4. Every panel query actually returns data. The fastest way to find a typo
for q in \
  'sum by (route) (rate(http_requests_total[5m]))' \
  'sum(rate(http_requests_total{status_code=~"5.."}[5m])) / clamp_min(sum(rate(http_requests_total[5m])), 0.001)' \
  'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))' \
  'nodejs_eventloop_lag_p99_seconds'; do
  printf '%s -> ' "$(echo "$q" | cut -c1-45)"
  curl -sG localhost:9000/api/v1/query --data-urlencode "query=$q" | jq -r '.status + " n=" + (.data.result|length|tostring)'
done
# expected: success for all four. n=0 means no data yet, not a broken query —
#           generate traffic and retry (chapter 04 §7.5)

# 5. The template variable resolves
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" \
  "localhost:5001/api/datasources/proxy/uid/prometheus/api/v1/label/route/values" | jq -r '.data[]'
# expected: your route patterns. If a UUID appears here, chapter 05 §3's
#           resolveRoute is broken and the dropdown is about to have thousands
#           of entries
```

Step 5 doubles as a cardinality alarm. The variable dropdown is the first place an unbounded route
label becomes visible as a human problem rather than a number in a graph.

## If you skip this

Your dashboards live in a volume and cannot be reviewed, restored or shared. More immediately, you
will use literal `[5m]` windows in panels, and every graph will gap when you zoom in — which reads
as missing data and sends you looking for a scrape problem that does not exist.

---

Previous: [09 — Grafana & provisioning](./09-grafana-provisioning.md) · Next: [11 — Loki & logs](./11-loki-and-logs.md)
