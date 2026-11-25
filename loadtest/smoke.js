// loadtest/smoke.js
//
// 1 VU, 30s. Run this before every ramp. A load test against a broken script
// produces confident nonsense, and the failure modes look identical to real
// ones: a 401 from an expired token reads as an "error rate" and a 404 from a
// bad slug reads as a "failure under load".
import http from 'k6/http';
import { check, sleep } from 'k6';
import { API, BASE, provision, authHeaders } from './lib/api.js';

export const options = {
  vus: 1,
  duration: '30s',
  // Stricter than the ramps: at 1 VU there is no queueing, so anything slow
  // here is slow on its own merits.
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  return provision();
}

export default function (data) {
  const auth = authHeaders(data);

  // Exercise every endpoint the ramps use, so a shape change breaks here
  // rather than halfway through a ten-minute run.
  check(http.get(`${BASE}/health/live`), {
    'health 200': (r) => r.status === 200,
  });

  check(http.get(`${API}/forms`, auth), {
    'forms 200': (r) => r.status === 200,
    'forms envelope': (r) => r.json('success') === true,
  });

  check(http.get(`${API}/public/forms/${data.slug}`), {
    'public form 200': (r) => r.status === 200,
    'published version matches': (r) =>
      r.json('data.publicationVersion') === data.publicationVersion,
  });

  check(
    http.post(
      `${API}/public/forms/${data.slug}/submissions`,
      JSON.stringify({
        publicationVersion: data.publicationVersion,
        answers: { q1: 'smoke' },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
    { 'submission 2xx': (r) => r.status >= 200 && r.status < 300 },
  );

  sleep(1);
}

export function teardown(data) {
  console.log(`\nclean up with:\n  docker exec openform-postgres psql -U openform -d openform -c "delete from users where email = '${data.email}';"`);
}
