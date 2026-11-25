// loadtest/lib/api.js
//
// Shared setup for every scenario. Everything here runs ONCE, in k6's setup()
// stage, before any virtual user starts — which matters for more than tidiness:
// the `auth` throttler in src/common/throttling/throttling.module.ts is
// hardcoded to 10 logins per 60s and is NOT lifted by any env var, so the suite
// has exactly one login in it and reuses the token.
import http from 'k6/http';
import { fail } from 'k6';

export const BASE = __ENV.BASE_URL || 'http://localhost:3000';
export const API = `${BASE}/api/v1`;

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Every response in this API is {success, message, meta, data}. */
function unwrap(res, what) {
  if (res.status < 200 || res.status >= 300) {
    fail(`${what} failed: HTTP ${res.status} ${res.body}`);
  }
  const body = res.json();
  if (!body.success) fail(`${what} rejected: ${JSON.stringify(body)}`);
  return body.data;
}

/**
 * Registers a throwaway user, logs in, and publishes a form.
 *
 * The form flow is four calls and cannot be shortened: a form is created as a
 * draft with an empty schema, and publishing a schema with no fields is
 * rejected with "Add at least one field to publish." So: create → PATCH a
 * one-field schema → publish. Each mutation carries expectedDraftRevision,
 * which increments on every write (PRD §11 optimistic concurrency), so the
 * revision has to be threaded through rather than assumed.
 */
export function provision() {
  const stamp = `${Date.now()}`;
  const email = `k6-loadtest-${stamp}@openforms.test`;
  const password = 'LoadTestPassw0rd!';

  unwrap(
    http.post(
      `${API}/auth/register`,
      JSON.stringify({ firstName: 'Load', lastName: 'Test', email, password }),
      { headers: JSON_HEADERS },
    ),
    'register',
  );

  const login = unwrap(
    http.post(`${API}/auth/login`, JSON.stringify({ email, password }), {
      headers: JSON_HEADERS,
    }),
    'login',
  );
  const token = login.access_token;
  const auth = { ...JSON_HEADERS, Authorization: `Bearer ${token}` };

  const created = unwrap(
    http.post(`${API}/forms`, JSON.stringify({ title: `k6 load test ${stamp}` }), {
      headers: auth,
    }),
    'create form',
  );

  // draftRevision 0 -> 1
  const patched = unwrap(
    http.patch(
      `${API}/forms/${created.id}`,
      JSON.stringify({
        expectedDraftRevision: created.draftRevision,
        schema: {
          schemaVersion: 1,
          fields: [{ id: 'q1', label: 'Your name', type: 'text', required: false }],
        },
      }),
      { headers: auth },
    ),
    'patch schema',
  );

  const published = unwrap(
    http.post(
      `${API}/forms/${created.id}/publish`,
      JSON.stringify({ expectedDraftRevision: patched.draftRevision }),
      { headers: auth },
    ),
    'publish',
  );

  return {
    token,
    email,
    formId: created.id,
    slug: created.slug,
    publicationVersion: published.publicationVersion,
  };
}

export const authHeaders = (data) => ({
  headers: { Authorization: `Bearer ${data.token}` },
});

/**
 * Step-and-hold ramp, shared by every scenario.
 *
 * The holds are the point. A continuous ramp tells you where it broke; the
 * plateaus tell you whether it was ever STABLE at a level, which is the number
 * you can actually promise. Read the knee as the last plateau where p95 is flat.
 */
export const rampStages = (peak) => [
  { duration: '20s', target: Math.round(peak * 0.05) },
  { duration: '40s', target: Math.round(peak * 0.05) },
  { duration: '20s', target: Math.round(peak * 0.25) },
  { duration: '40s', target: Math.round(peak * 0.25) },
  { duration: '20s', target: Math.round(peak * 0.5) },
  { duration: '40s', target: Math.round(peak * 0.5) },
  { duration: '20s', target: peak },
  { duration: '40s', target: peak },
  { duration: '20s', target: 0 },
];

/**
 * Thresholds are what make this a test rather than a benchmark: k6 exits
 * non-zero when they are breached, so "how much load can it hold" gets a
 * definition instead of a vibe.
 *
 * These are deliberately NOT tuned to pass. A ramp that ends above its peak
 * capacity SHOULD fail them — the failure is the finding, and the per-stage
 * numbers show where it stopped holding.
 */
export const thresholds = {
  http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<500', 'p(99)<1000'],
};
