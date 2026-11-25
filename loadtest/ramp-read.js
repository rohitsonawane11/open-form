// loadtest/ramp-read.js
//
// GET /api/v1/forms — the authenticated hot path, and the scenario the whole
// exercise is really about: JwtAuthGuard, ThrottlerGuard, a paginated query,
// the response envelope. If the DB pool is the ceiling, it shows up here first.
import http from 'k6/http';
import { check } from 'k6';
import { API, provision, authHeaders, rampStages, thresholds } from './lib/api.js';

export const options = {
  stages: rampStages(200),
  thresholds,
};

export function setup() {
  return provision();
}

export default function (data) {
  const res = http.get(`${API}/forms`, authHeaders(data));
  check(res, {
    '200': (r) => r.status === 200,
    // A 429 here means THROTTLE_LIMIT did not apply and the run is void —
    // check the API was started via loadtest/run-api.sh.
    'not throttled': (r) => r.status !== 429,
  });
}

export function teardown(data) {
  console.log(`\nclean up with:\n  docker exec openform-postgres psql -U openform -d openform -c "delete from users where email = '${data.email}';"`);
}
