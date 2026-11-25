// loadtest/ramp-health.js
//
// GET /health/live — the calibration run. No database, no auth guard, no
// throttler, and it is excluded from the metrics middleware, so this measures
// the Node process with nothing else in the way. Every other scenario's number
// is best read as a fraction of this one.
//
// Note: because it IS excluded from the metrics middleware, this traffic does
// NOT appear on the Grafana dashboard. That is correct behaviour, and worth
// knowing before you go looking for the line.
import http from 'k6/http';
import { check } from 'k6';
import { BASE, rampStages, thresholds } from './lib/api.js';

export const options = {
  stages: rampStages(200),
  thresholds,
};

export default function () {
  check(http.get(`${BASE}/health/live`), { '200': (r) => r.status === 200 });
}
