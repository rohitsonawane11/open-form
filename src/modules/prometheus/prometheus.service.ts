// src/modules/prometheus/prometheus.service.ts
import { Injectable } from '@nestjs/common';
import * as client from 'prom-client';

@Injectable()
export class PrometheusService {
  // you have during an incident.
  readonly httpRequestsTotal: client.Counter<
    'method' | 'route' | 'status_code'
  >;

  // Public and readonly so collaborators increment them but cannot reassign
  // them. Defined here rather than scattered across feature modules so that
  // one file answers "what does this service expose", which is the question
  readonly httpRequestDuration: client.Histogram<
    'method' | 'route' | 'status_code'
  >;
  readonly httpRequestsInFlight: client.Gauge<'method' | 'route'>;
  /**
   * One registry for the whole process, owned here.
   *
   * Deliberately NOT prom-client's global `client.register`: a global is shared
   * with any library that also uses prom-client, and `collectDefaultMetrics`
   * against a global throws "already registered" if this provider is ever
   * instantiated twice — which the two .spec.ts files in this folder do, once
   * per test file.
   *
   * The consequence is that every metric in this app must pass
   * `registers: [this.registry]` explicitly. That is the trade-off: a little
   * ceremony in exchange for never fighting a global.
   */
  private readonly registry: client.Registry;

  constructor() {
    this.registry = new client.Registry();

    // Stamped onto every sample in this registry. `job` and `instance` are
    // added by Prometheus at scrape time, so they are not repeated here.
    this.registry.setDefaultLabels({ app: 'open-form' });

    // The 27 process/runtime metrics. Chapter 07 covers which of them matter.
    client.collectDefaultMetrics({ register: this.registry });

    this.httpRequestsTotal = new client.Counter({
      name: 'http_requests_total',
      help: 'Total HTTP requests, by method, route pattern and status code.',
      // Every label here is bounded: ~5 methods, 27 route patterns, and the
      // handful of status codes this API actually returns. See §5.
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });

    this.httpRequestDuration = new client.Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds, by method, route pattern and status code.',
      labelNames: ['method', 'route', 'status_code'],
      // Buckets are permanent: stored data cannot be re-bucketed later, so
      // this is the one decision worth spending five minutes on. See §4.
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.httpRequestsInFlight = new client.Gauge({
      name: 'http_requests_in_flight',
      help: 'HTTP requests currently being served.',
      // No status_code: the request has not finished, so it has no status yet.
      labelNames: ['method', 'route'],
      registers: [this.registry],
    });
  }

  getMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  /**
   * The content type prom-client itself declares. Hand-writing
   * 'text/plain' works, but this carries the version and charset parameters
   * Prometheus expects, and it tracks the library if the format changes.
   */
  getContentType(): string {
    return this.registry.contentType;
  }
}
