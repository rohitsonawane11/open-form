// loadtest/ramp-public.js
//
// GET /api/v1/public/forms/:slug — the unauthenticated read a respondent hits
// when they open a form link. Same database path as the authenticated read but
// with no JWT verification, so the difference between this and ramp-read is the
// cost of the guard.
import http from 'k6/http';
import { check } from 'k6';
import { API, provision, rampStages, thresholds } from './lib/api.js';

export const options = {
  stages: rampStages(200),
  thresholds,
};

export function setup() {
  return provision();
}

export default function (data) {
  const res = http.get(`${API}/public/forms/${data.slug}`);
  check(res, {
    '200': (r) => r.status === 200,
    'not throttled': (r) => r.status !== 429,
  });
}

export function teardown(data) {
  console.log(`\nclean up with:\n  docker exec openform-postgres psql -U openform -d openform -c "delete from users where email = '${data.email}';"`);
}
