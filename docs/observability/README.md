# Observability — Prometheus, Grafana, Loki, Alertmanager

A learning series. It takes this repository from "Prometheus is running and scrapes one endpoint
that returns nothing useful" to a provisioned metrics, logs and alerting stack you understand line
by line.

It is written against **this** codebase — your routes, your entities, your `src/common` conventions
— not a generic sample app. Where a chapter shows a metric, it is a metric that makes sense for a
form-builder API with public submission endpoints.

> **These chapters do not change `src/`.** Every TypeScript block is yours to type. That is the
> point: you asked to understand each line you write, and code you paste is code you skim. The
> configuration files (`prometheus/`, `grafana/`, `docker-compose.yml`) are the exception — those
> you will genuinely edit as you go.

## What you will have at the end

- Request rate, error rate and latency for all 27 endpoints, labelled by route pattern.
- Database pool and query metrics, so you can see saturation before it becomes a timeout.
- Domain metrics that answer product questions: submissions per form, failed logins per minute.
- Three infrastructure exporters, scraped and ranked by how much they actually tell you.
- Grafana dashboards and data sources provisioned from files in this repo, so `docker compose up`
  on a fresh machine yields a working dashboard rather than an empty Grafana.
- Application logs in Loki, queryable by `requestId`, correlated with the metrics above.
- Alerts that fire on user-visible symptoms, routed through Alertmanager.

## Order

### Part 1 — Concepts and Prometheus

| # | Document | Gives you |
|---|---|---|
| 01 | [Why observability](./01-why-observability.md) | The three pillars and what each is bad at; RED and USE; why cardinality is the thing that kills you |
| 02 | [Prometheus setup](./02-prometheus-setup.md) | Every directive in `prometheus.yml`, the TSDB, container networking, and the two failures we already hit |
| 03 | [Metric types & exposition format](./03-metric-types.md) | Counter/Gauge/Histogram/Summary, read off your own `/api/v1/metrics` output |
| 04 | [PromQL](./04-promql.md) | Instant vs range vectors, `rate`, aggregation, `histogram_quantile`, and the four classic mistakes |

### Part 2 — Instrumenting this app

| # | Document | Gives you |
|---|---|---|
| 05 | [Instrumenting NestJS](./05-instrumenting-nestjs.md) | The two structural fixes, then the RED interceptor with route-pattern labels |
| 06 | [Domain & database metrics](./06-domain-and-db-metrics.md) | Pool gauges, query histograms, and metrics that answer product questions |
| 07 | [Runtime metrics](./07-runtime-metrics.md) | What `collectDefaultMetrics()` gives you, and the four of its 27 metrics worth watching |
| 08 | [Exporters](./08-exporters.md) | `postgres_exporter`, cAdvisor, `node_exporter` — ranked for this app |

### Part 3 — Grafana, logs, alerts

| # | Document | Gives you |
|---|---|---|
| 09 | [Grafana & provisioning](./09-grafana-provisioning.md) | Data sources and dashboards as committed files |
| 10 | [Building dashboards](./10-dashboards.md) | The RED dashboard panel by panel, then exported to JSON |
| — | [**Dashboard walkthrough**](./dashboard-walkthrough.md) | The real dashboard in this repo (`grafana/dashboards/api-health.json`), built panel by panel — colour validated, every query checked |
| — | [**Load testing with k6**](./load-testing.md) | What the API actually holds, measured — and the predicted bottleneck being proved wrong |
| 11 | [Loki & logs](./11-loki-and-logs.md) | Shipping pino's stdout via Alloy, LogQL, and log/metric correlation by `requestId` |
| 12 | [Alerting](./12-alerting.md) | Recording and alerting rules, Alertmanager routing, the four alerts that matter |
| 13 | [Production](./13-production.md) | Securing `/metrics`, retention, cardinality budgets, SLOs and burn-rate alerts |
| 14 | [Troubleshooting & reference](./14-troubleshooting.md) | Cheat sheets, the failure catalogue, glossary |

## Reading order

Chapters 01–04 are reading; nothing to install. 05 is where you first type code.

If you would rather see something working before learning the theory, take
**02 → 05 → 09 → 10**. That gives you a live RED dashboard in about an hour, and 01, 03 and 04 will
make considerably more sense afterwards because you will have the thing in front of you.

## Where this plugs into the existing docs

| Existing doc | Relationship |
|---|---|
| [04 — Logger](../04-logger.md) | Chapter 11 keeps its pino setup, extends `redact` to the request bodies PRD §14 names, and ships its stdout to Loki |
| [05 — Request ID & HTTP logging](../05-request-context.md) | Chapter 11 uses its `requestId` as the log/metric correlation key |
| [08 — Health module](../08-health.md) | Health probes answer "is it alive"; metrics answer "is it healthy". Chapter 01 draws the distinction |
| [19 — Docker, deployment & README](../19-deployment.md) | Chapter 13 lists what to add to its `### Production checklist` |

## Conventions in this series

| Rule | Why |
|---|---|
| Metric names carry a unit suffix: `_seconds`, `_bytes`, `_total` | Prometheus convention; `histogram_quantile` output is meaningless without a known unit |
| Base units only — seconds, not milliseconds; bytes, not megabytes | Grafana formats for humans; storing pre-scaled values makes every query carry a conversion |
| Labels hold bounded sets only. Never a UUID, never a raw URL | Chapter 01 §4 does the arithmetic on why |
| Alerts fire on symptoms users feel, never on causes | Chapter 12 §6 |
| Dashboards and data sources are files in this repo, never UI state | Chapter 09 |
