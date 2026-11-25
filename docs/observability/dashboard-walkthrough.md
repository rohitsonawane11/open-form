# Building the API health dashboard

> A companion to [10 — Building dashboards](./10-dashboards.md). That chapter is the theory; this one
> builds the specific dashboard committed at `grafana/dashboards/api-health.json`, panel by panel,
> and explains why each one looks the way it does.
>
> Everything here is live. Open it at **http://localhost:5001/d/open-form-api**.

## Why

You have exactly three custom metrics — `http_requests_total`, `http_request_duration_seconds` and
`http_requests_in_flight` — plus the 27 runtime metrics `collectDefaultMetrics()` registers. No
database metrics, no exporters, no logs. The question this answers is how much a good dashboard can
do with that, and the answer is: nearly everything you need to triage an incident.

The dashboard is deliberately **not** a wall of every metric you have. It is an argument about what
to look at first.

## 1. The shape: symptoms above, causes below

Four rows, and the order is the diagnosis:

| Row | Question it answers |
|---|---|
| **1 — Headline stats** | Is anything wrong *right now*? |
| **2 — Traffic & latency** | Which part is wrong, and how wrong? |
| **3 — Breakdown** | What kind of wrong — clients, us, or one endpoint? |
| **4 — Runtime** (collapsed) | *Why* — the cause behind the symptom |

Rows 1–3 fit one laptop screen. If triage needs scrolling, triage does not happen. The runtime row
is collapsed because you only open it once something above it has told you to.

That ordering is also the symptom/cause rule from [chapter 01 §5](./01-why-observability.md) made
physical: the things a user can feel are at the top, and the resource numbers that explain them are
below. Nobody is paged because CPU is at 85%.

## 2. Build the first panel by hand

Do this once before reading the JSON. Reading dashboard JSON without having built a panel is like
reading a diff of a file you have never opened.

1. **Dashboards → New → New dashboard → Add visualisation**, pick `Prometheus`.
2. The query editor opens in **Builder** mode. Click **Code** — builder mode hides exactly the
   structure you are trying to learn.
3. Enter the request-rate query:

   ```promql
   sum(rate(http_requests_total[$__rate_interval]))
   ```

4. Top right, change **Time series** to **Stat**.
5. Right-hand pane: **Standard options → Unit → Throughput → requests/sec (reqps)**.
6. **Stat styles → Graph mode → Area.** This is what turns a dead number into a sparkline, and it is
   the single highest-value setting on the panel — "0.4% errors" reads very differently if it was
   0.01% ten minutes ago.
7. **Panel options → Title**: `Request rate`. **Description**: write a real sentence. Grafana renders
   it as an ⓘ tooltip on the panel corner, and it is the dashboard explaining itself at 3am.
8. **Apply**, then panel title → **Edit → Panel JSON**.

Everything you clicked is in that JSON. That mapping — UI control to JSON field — is the whole point
of the exercise.

## 3. `$__rate_interval`, and the setting that breaks it

The query used `$__rate_interval`, not `[5m]`. Grafana substitutes it at query time:

```
$__rate_interval = max(4 × scrape_interval, $__interval + scrape_interval)
```

It satisfies [chapter 04 §3](./04-promql.md)'s rule — a rate window of at least four scrape
intervals — automatically, at every zoom level. A literal `[5m]` is wrong at both ends: zoom into
five minutes and the window covers the whole view, flattening everything; zoom out to a week and you
are throwing away resolution.

It is computed from the data source's `timeInterval`, which **must** match Prometheus's actual
`scrape_interval`. Both are now 15s:

```yaml
# prometheus/prometheus.yml
global:
  scrape_interval: 15s
```

```yaml
# grafana/provisioning/datasources/prometheus.yml
    jsonData:
      timeInterval: "15s"
```

Before this, `prometheus.yml` set `scrape_timeout` but no `scrape_interval`, so it inherited the **1m
default** — which makes `$__rate_interval` 4m or more, so every graph lagged minutes behind reality
and any window under about fifteen minutes rendered empty or jagged. **No dashboard looks good on a
1m scrape interval.** If your panels look coarse and sluggish, check this first.

## 4. The grid

`gridPos` stops being trial and error once you know it is a **24-column** grid:

```json
"gridPos": { "h": 9, "w": 12, "x": 0, "y": 4 }
```

- `w` is columns out of 24 — `12` is half width, `8` a third, `6` a quarter.
- `x` is the left edge in columns. Two panels at the same `y` with `x: 0` and `x: 12` sit side by side.
- `h` is grid rows of roughly 30px. `h: 4` is a stat tile, `h: 9` a comfortable graph.
- `y` is vertical position; panels sharing a `y` form a row.

This dashboard: four `6×4` tiles at `y: 0`, two `12×9` graphs at `y: 4`, three `8×9` panels at
`y: 13`, then a row header at `y: 22` with four `6×7` panels inside it.

A `row` panel with `"collapsed": true` holds its children in its **own** `panels` array rather than
the dashboard's. That is why a script that walks `dashboard.panels` must recurse into rows, or it
silently misses a quarter of the dashboard.

## 5. Colour, computed rather than chosen

Colour is the last decision, not the first, and most of it is determined rather than picked. Three
different jobs appear on this dashboard and each has one rule.

### Status means state

The status-code panel uses a reserved status scale, never categorical colours, because here the
colour *means* good or bad:

| Series | Hex | Role |
|---|---|---|
| 2xx | `#0ca30c` | good |
| 3xx | `#898781` | neither — muted grey |
| 4xx | `#fab219` | warning |
| 5xx | `#d03b3b` | critical |

3xx is grey on purpose. A redirect is not a success and not a failure, and giving it a palette hue
would imply it belongs to the same scale as the other three.

### Ordinal means position in a sequence

p50, p95 and p99 are the *same measurement* at increasing severity, so they take one hue in
light-to-dark steps rather than three unrelated colours:

```
p50 #86b6ef   →   p95 #3987e5   →   p99 #1c5cab
```

The reader sees the ordering in the colour itself. Three arbitrary hues would make the viewer consult
the legend to recover an order that the data already has.

### Categorical means identity

The traffic panel groups routes by resource — `auth`, `forms`, `submissions`, `public`, `templates`,
`users` — each pinned to a fixed hue by a `byName` override.

Two rules drove that grouping, and both are worth internalising:

- **Never cycle hues past eight.** There are about fourteen route patterns. A ninth categorical
  colour is indistinguishable from an existing one under colour-vision deficiency, so the answer is
  to fold the tail in, not to generate more colours. Six resource groups fit comfortably.
- **Colour follows the entity, never its rank.** The obvious implementation is
  `topk(8, sum by (route) (...))`, and it is a trap: as ranks shift, Grafana repaints the survivors,
  so a reader who learned "forms is orange" is actively misled. Fixed `byName` overrides on stable
  group names cannot do that.

The seventh series, **no such endpoint**, is also grey, for the same reason as 3xx: it is not a
resource. A spike in it is usually someone probing you, which is worth seeing and is not worth a
palette slot.

It matches two label values, and finding that out required looking rather than assuming:

```promql
sum(rate(http_requests_total{route=~"unmatched|.*splat.*"}[$__rate_interval]))
```

`resolveRoute` in chapter 05 returns the literal `'unmatched'` when Express matched no route — but
Nest on Express 5 registers a **catch-all for the global prefix**, so an unknown path under
`/api/v1` *does* match a route, and gets that catch-all's pattern: `/api/v1{/*splat}`. Only a request
outside the prefix (`/nope`) reaches no route at all. A panel matching only `unmatched` would
therefore miss almost every 404 this API serves — on this install, 18 of 19 of them.

### These hexes were validated, not eyeballed

Grafana's `fixedColor` does **not** swap between light and dark themes: one hex renders on both
surfaces. So every colour here had to clear the lightness band and the 3:1 contrast floor against
*both* Grafana panel surfaces (`#ffffff` and `#181b1f`), and adjacent pairs had to clear a
colour-vision-deficiency separation threshold under simulated protanopia and deuteranopia.

That is a measurement, not a judgement, so it was measured. The first candidate pair failed: the
light-theme orange `#eb6834` sits at lightness 0.671, just outside the dark band's 0.67 ceiling.
Swapping to `#d95926` passes both. Do not try to reason about this by looking at swatches — run the
numbers.

## 6. The panels, and why each is the shape it is

### Row 1 — stat tiles

Four numbers, each with a sparkline.

```promql
# Request rate — no thresholds. There is no such thing as a bad request rate;
# colouring it would invent a judgement the metric cannot support.
sum(rate(http_requests_total{route=~"$route", method=~"$method"}[$__rate_interval]))

# Error ratio — note `or vector(0)` on the numerator.
(sum(rate(http_requests_total{..., status_code=~"5.."}[$__rate_interval])) or vector(0))
  / clamp_min(sum(rate(http_requests_total{...}[$__rate_interval])), 0.001)

# p95 latency
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{...}[$__rate_interval])))

# In flight
sum(http_requests_in_flight{job="nestjs-open-form"})
```

The `or vector(0)` is not decoration. Without it, a service with no 5xx returns an **empty**
numerator, empty propagates through the division, and the tile reads "No data" — which looks
identical to a broken query. That is [chapter 04 §7.5](./04-promql.md) biting on a real panel, and it
was caught by querying the expression rather than by looking at the dashboard.

A **ratio, not a count**: five errors a second is nothing at 5,000 rps and an outage at six.
`clamp_min` on the denominator keeps an idle service at 0 instead of dividing by zero.

Thresholds only where a number has a real meaning — error ratio (1% amber, 5% red) and p95 (300ms,
1s). Request rate and in-flight get none.

### Row 2 — traffic and latency

Both `12×9`. The traffic panel is discussed in §5. The latency panel plots three quantiles **unstacked**:

> Stacking is correct on the status-code panel and wrong here. Status classes genuinely sum to the
> total request rate. Percentiles do not sum — a stacked p50+p95+p99 draws a top line equal to their
> sum, which is a number with no meaning. This is the most common way a latency panel goes wrong.

Legends are **tables with last / mean / max**, not Grafana's default list. On a panel broken out by
group, that legend *is* the top-N table you would otherwise add a panel for, and it gives every value
a route that is not the tooltip — tooltips enhance, they never gate.

### Row 3 — the breakdown

**Status code mix** separates "clients are sending rubbish" from "we are broken". Those are
indistinguishable in a single error count and need opposite responses. A 422 from answer validation
is the API working correctly.

**Latency distribution** is the heatmap, and it is the panel that justifies this dashboard over a
simpler one. It renders `http_request_duration_seconds_bucket` directly — colour is how many requests
landed in that latency band in that time slice.

It shows what percentiles mathematically cannot. Two distinct populations — a fast path and a slow
one — appear here as two separate bands, while p50/p95/p99 collapse them into a single value
somewhere in the middle that describes neither. Bimodality, long tails and a rising floor are all
visible as *shape*.

Three settings make it work:

```json
"options": {
  "calculate": false,
  "color": { "mode": "scheme", "scheme": "Blues" },
  "cellGap": 2
}
```

- `calculate: false` — the buckets already exist. Leaving it `true` makes Grafana re-bucket raw
  values client-side and throws away the histogram you built.
- The target needs `"format": "heatmap"` and `legendFormat: "{{le}}"`, and the query must keep `le`:
  `sum by (le) (rate(..._bucket[$__rate_interval]))`.
- A **single-hue** scheme. A rainbow scale implies an ordering between hues that does not exist;
  magnitude is one hue, light to dark.

**All routes** is the table, and it does two jobs. It carries the per-route detail the grouped
traffic panel deliberately gives up — and it is the table-view twin that keeps the dashboard
accessible, since every value on it is readable without interpreting a colour.

Three instant queries merged into one table:

```json
"transformations": [
  { "id": "merge" },
  { "id": "organize", "options": {
      "excludeByName": { "Time": true, "__name__": true, "app": true, "instance": true, "job": true },
      "renameByName": { "route": "Route", "Value #A": "req/s", "Value #B": "Err%", "Value #C": "p95" } } }
]
```

Multiple targets on one table panel produce `Value #A`, `Value #B`, `Value #C`; `merge` joins them on
their shared labels and `organize` renames and hides columns. The Err% column zero-fills with
`or <same shape> * 0` so a route with no errors reads `0` rather than vanishing from the table.

> **This table is also your cardinality alarm.** The Route column must show *patterns* —
> `/api/v1/forms/:formId`. A literal UUID here means the middleware is labelling by resolved path and
> is about to create one permanent time series per form your users create. Check it after any change
> to `resolveRoute`.

### Row 4 — runtime

Collapsed, because it answers "why" and you only ask that once something above says so.
[Chapter 07 §6](./07-runtime-metrics.md) argues the selection: of 27 runtime metrics, four earn a
panel.

**Event loop lag p99** is the one to know. When it rises, latency rises on every endpoint at once —
including ones that do no I/O — while CPU, memory and Postgres all look fine. Nothing else on this
dashboard explains that, and without this panel the incident has no explanation available at all.

**Memory** plots heap used and RSS **on one axis**, both in bytes:

> Never a dual-axis chart. Two y-scales on one plot make the alignment arbitrary, so the chart
> invents a correlation that is not in the data. If two measures do not share a unit, they are two
> panels. Here they share one, and the *gap* between them is the information: heap climbing with RSS
> is a JavaScript leak; RSS climbing while heap stays flat is a native one.

**CPU** deliberately has no threshold, for the reason chapter 12 gives for having no CPU alert.

One trap worth naming, because it bit during the build: adding the Prometheus self-scrape job means
`process_cpu_seconds_total` and `process_resident_memory_bytes` now exist for **two** jobs — your API
and Prometheus itself. An unscoped query silently plots both. Every runtime query here carries
`{job="nestjs-open-form"}`.

## 7. Template variables

`$route` and `$method`, both multi-select with **Include All**:

```promql
label_values(http_requests_total, route)
```

Used in panels as `{route=~"$route"}` — and `=~` is mandatory, not stylistic. Grafana expands a
multi-select into a regex alternation (`a|b|c`), and "All" expands to the `allValue` of `.*`. With a
plain `=` matcher, every one of those expands to a literal string that matches nothing, and the panel
silently goes blank.

They sit in one row above every panel they scope, which is the right place for a filter — never
inside a panel card, and never per-chart.

> A variable is populated from **what exists in the TSDB**, not from your code. A route with no
> traffic in the dashboard's time range does not appear in the dropdown — correct, and occasionally
> startling: an endpoint that is completely broken and serving nothing can vanish from the list.

## 8. Annotations

```json
{
  "name": "Restarts",
  "expr": "changes(process_start_time_seconds{job=\"nestjs-open-form\"}[$__rate_interval]) > 0",
  "iconColor": "#d03b3b"
}
```

A vertical line on every panel whenever the process restarts. This is the highest-value annotation to
add first: a large share of "why does the graph look strange" questions are answered by noticing that
the process restarted at that exact moment.

`graphTooltip: 1` on the dashboard adds a **shared crosshair** — hovering one panel draws the
time cursor on all of them. On a dashboard whose whole premise is reading several panels at one
instant, this is the difference between four charts and one timeline.

## 9. Export, commit, provision

```
grafana/
├── provisioning/
│   ├── datasources/prometheus.yml   # uid namespaced, timeInterval 15s
│   ├── dashboards/default.yml       # the file provider
│   ├── alerting/empty.yaml          # placeholder — see below
│   └── plugins/empty.yaml           # placeholder
└── dashboards/
    └── api-health.json              # this dashboard
```

Three edits to make to any JSON exported from the UI before committing:

| Field | Do |
|---|---|
| `id` | Set to `null`. It belongs to one Grafana database and collides elsewhere |
| `uid` | Keep stable and human-chosen (`open-form-api`). It is the permalink |
| `datasource` | Replace any `${DS_PROMETHEUS}` input placeholder with the literal `uid` — "Export for sharing externally" inserts those, and provisioning cannot resolve them |

### The uid collision that broke this dashboard

Worth reading even if yours works, because the failure mode gives you almost nothing to go on.

The datasource was first provisioned with `uid: prometheus`. The dashboard then loaded with a perfect
layout, populated variables, a working annotation toggle — and **every panel reading "No data"** with
`An error occurred within the plugin`.

The cause: this Grafana already had a hand-made datasource *named* `prometheus`, pointing at
`http://localhost:9000`. A uid equal to another datasource's **name** is ambiguous, and Grafana bound
every panel to the wrong one. `localhost:9000` from inside the Grafana container is Grafana's own
loopback, where nothing listens — hence `dial tcp [::1]:9000: connect: connection refused`, the same
mistake as [chapter 02 §4](./02-prometheus-setup.md) from a different direction.

Nothing in the UI shows which datasource a panel actually bound to. The log does:

```bash
docker logs grafana --since 2m 2>&1 | grep -E 'Partial data response|statusSource=downstream'
# dsUid=bg4sycd47l4aod dsName=prometheus ... referer=".../d/open-form-api"
#  ^ a random uid, not the one pinned in the JSON — that mismatch is the bug
```

Two fixes, both applied:

- **Namespace the uid** (`openform-prometheus`) and give the datasource a distinct name
  (`OpenForms Prometheus`), so no collision is possible.
- **`deleteDatasources` before re-inserting.** Provisioning cannot change a uid in place — it matches
  the existing record by name, finds a different uid, and fails the entire provisioning module with
  `Datasource provisioning error: data source not found`, which also stops *dashboard* provisioning.

The general lesson: a panel that renders but shows "No data" is three different bugs wearing the same
coat — an empty query result, a broken query, and a panel bound to the wrong datasource. Query the
expression against Prometheus directly to rule out the first two, then read the Grafana log for the
third.

Two mounts put it in the container:

```yaml
# docker-compose.yml
    volumes:
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
```

> **Mounting `provisioning` replaces the whole directory**, including the empty `alerting/` and
> `plugins/` subdirectories the image ships — and Grafana logs an error for each missing one on every
> start. A `.gitkeep` placeholder is worse: Grafana scans every file in those directories and warns
> about any suffix other than `.yaml`, `.yml` or `.json`. Hence two files containing nothing but
> `apiVersion: 1`. It matters because "grep the log for provisioning errors" has to stay a useful
> check.

> **`GF_SECURITY_ADMIN_PASSWORD` is deliberately absent.** Recent Grafana re-applies that variable to
> the admin user on *every* start, so adding it to a running instance silently overwrites the password
> you set at first login. It belongs in a fresh setup, not this one.

### The `allowUiUpdates` trap

The provider sets `allowUiUpdates: true`, so you can experiment in the UI. Those edits are **not**
written back to the file, and `updateIntervalSeconds: 10` means they are discarded within ten
seconds. The workflow that actually works is: edit in the UI → **export the JSON** → write it to the
file. Set `allowUiUpdates: false` once a dashboard has settled and the UI will show it as read-only,
which is the honest state.

## 10. What to add as the series progresses

This dashboard is scoped to what is instrumented today. As the remaining chapters land:

| Chapter | Add |
|---|---|
| [06](./06-domain-and-db-metrics.md) | A **Database** row: pool connections waiting (the saturation signal, which moves before latency does), query duration, and a Submissions panel by `outcome` — the panel that separates a validation regression from a bot attack |
| [08](./08-exporters.md) | Postgres connection saturation and `idle in transaction` from `postgres_exporter` |
| [11](./11-loki-and-logs.md) | A **Logs** panel on the Loki data source, same time range. Spike and explanation on one screen |
| [13](./13-production.md) | An SLO row: error budget remaining and burn rate |

Resist adding all of them. A dashboard with forty panels gets read as carefully as one with none; the
test for a new panel is whether it would change what you do next.

## Verify

```bash
# 1. The JSON is valid and internally consistent — run before every commit
python3 -c "
import json; d=json.load(open('grafana/dashboards/api-health.json'))
assert d['uid']=='open-form-api', 'uid must stay stable'
assert d.get('id') is None, 'strip the numeric id'
ps=[p for p in d['panels'] if p['type']!='row']+[q for r in d['panels'] if r['type']=='row' for q in r.get('panels',[])]
for p in ps:
    assert p['datasource']['uid']=='openform-prometheus', p['title']
    assert p.get('description'), f\"no description: {p['title']}\"
print('ok', len(ps), 'panels')"
# expected: ok 13 panels

# 2. Prometheus is on 15s — everything else depends on it
curl -s localhost:9000/api/v1/status/config | python3 -c 'import sys,json;print(json.load(sys.stdin)["data"]["yaml"].splitlines()[1])'
# expected: scrape_interval: 15s

# 3. Grafana provisioned it, with NO errors or warnings
docker logs grafana --since 2m 2>&1 | grep provisioning | grep -E 'level=(error|warn)' || echo "clean"
docker exec grafana ls /var/lib/grafana/dashboards
# expected: clean, and api-health.json present

# 4. Every panel query returns data. This is the check that separates a working
#    dashboard from a pretty one — "No data" and a broken query look identical.
#    Variables are substituted with their All form.
python3 -c "
import json
d=json.load(open('grafana/dashboards/api-health.json'))
ps=[p for p in d['panels'] if p['type']!='row']+[q for r in d['panels'] if r['type']=='row' for q in r.get('panels',[])]
for p in ps:
    for t in p.get('targets',[]):
        e=t['expr'].replace('\$__rate_interval','5m').replace('\$route','.*').replace('\$method','.*')
        print(p['title'], t['refId'], e, sep='|')
" > /tmp/exprs.txt

while IFS='|' read -r title ref expr; do
  printf '%-26s %s  ' "${title:0:26}" "$ref"
  curl -sG localhost:9000/api/v1/query --data-urlencode "query=$expr" \
    | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["status"],"n="+str(len(d["data"]["result"])) if d["status"]=="success" else d.get("error","")[:60])'
done < /tmp/exprs.txt
# expected: success and n>=1 on every row, once traffic has run

# 5. Route labels are still patterns — the cardinality regression check
curl -s localhost:3000/api/v1/metrics | grep http_requests_total | grep -cE '[0-9a-f]{8}-[0-9a-f]{4}'
# expected: 0

# 6. Open it and look. The validator checks queries, not layout
open http://localhost:5001/d/open-form-api
```

Step 4 is the one to keep. Step 6 is not optional — no script catches a label collision, a panel
taller than its content, or a legend that has swallowed half the plot.

## If you skip this

You get Grafana's default experience: a dashboard assembled from whichever metrics were easiest to
plot, with `[5m]` literals that gap when you zoom, colours assigned by series order so filtering
repaints everything, latency and request rate stacked the same way, and no description on any panel —
so in six months nobody including you can say what a given line is supposed to mean.

---

Previous: [10 — Building dashboards](./10-dashboards.md) · Back to: [README](./README.md)
