// loadtest/ramp-write.js
//
// POST /api/v1/public/forms/:slug/submissions — the product's core write, and
// the most expensive path in the API: schema-driven answer validation, an
// insert into `submissions`, and an idempotency row.
//
// Lower peak than the reads on purpose. This writes a row per request to your
// development database; teardown prints the cleanup.
import http from 'k6/http';
import { check } from 'k6';
import { API, provision, rampStages, thresholds } from './lib/api.js';

export const options = {
  stages: rampStages(100),
  thresholds: {
    ...thresholds,
    // Writes are legitimately slower than reads, so the read latency budget
    // would fail for the wrong reason.
    http_req_duration: ['p(95)<800', 'p(99)<1500'],
  },
};

export function setup() {
  return provision();
}

export default function (data) {
  const res = http.post(
    `${API}/public/forms/${data.slug}/submissions`,
    JSON.stringify({
      publicationVersion: data.publicationVersion,
      answers: { q1: `vu${__VU}-iter${__ITER}` },
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(res, {
    '2xx': (r) => r.status >= 200 && r.status < 300,
    // 429 means SUBMISSION_THROTTLE_LIMIT did not apply; 409/422 would mean
    // FORM_SUBMISSION_CEILING was hit. Either way the run is measuring a guard.
    'not throttled': (r) => r.status !== 429,
  });
}

export function teardown(data) {
  console.log(`\nclean up with:\n  docker exec openform-postgres psql -U openform -d openform -c "delete from users where email = '${data.email}';"`);
}
