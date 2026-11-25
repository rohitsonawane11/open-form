#!/usr/bin/env bash
# loadtest/run-api.sh — start the API under load-test conditions.
#
# These overrides exist ONLY for load testing and must never become the
# defaults. Each one removes a guard that would otherwise be the thing you
# measure instead of the application.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "building…"
pnpm build

echo "starting API under load-test conditions"
exec env \
  NODE_ENV=production \
  `# Lifts the 100-requests-per-60s-per-IP cap. A load test runs from ONE IP, so` \
  `# without this every scenario flatlines at 1.67 req/s and returns 429 — which` \
  `# looks exactly like a hard capacity wall and is really just the limiter.` \
  THROTTLE_LIMIT=1000000 \
  `# AND shorten the window. This line is not optional, and leaving it out is a` \
  `# measurement bug we actually shipped and then caught in a CPU profile:` \
  `#` \
  `# @nestjs/throttler's in-memory storage keeps one timestamp per hit per key` \
  `# and calls pruneExpiredHits() on EVERY request, scanning the whole array.` \
  `# With limit=1000000 nothing is ever evicted for rejection, so the array grows` \
  `# to (requests within TTL) — at ~2900 rps over a 60s TTL that is ~174,000` \
  `# entries scanned per request. The cost is quadratic in throughput, and the` \
  `# profile showed pruneExpiredHits + increment at 38% of TOTAL process CPU.` \
  `#` \
  `# A 1s window caps the array at roughly one second of traffic. Measured on the` \
  `# public read: 2,181 rps with TTL=60 vs 6,556 rps with TTL=1 — 3x, from this` \
  `# one variable. The limiter is still the biggest single cost even at TTL=1, so` \
  `# treat every figure here as a FLOOR for the application itself.` \
  THROTTLE_TTL_SECONDS=1 \
  `# The write scenario otherwise stops at 10 submissions/min/IP/form…` \
  SUBMISSION_THROTTLE_LIMIT=1000000 \
  `# …and then again at 300 submissions per form (FORM_SUBMISSION_CEILING).` \
  FORM_SUBMISSION_CEILING=100000000 \
  `# A log line per request becomes its own bottleneck at high rates and would` \
  `# be attributed to application cost. NODE_ENV=production already drops the` \
  `# pino-pretty transport; this drops the per-request line too.` \
  LOG_LEVEL=warn \
  node dist/main
