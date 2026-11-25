# Load tests

k6 scenarios for the OpenForms API. Full method and results:
[`docs/observability/load-testing.md`](../docs/observability/load-testing.md).

## Run it

```bash
brew install k6

# Terminal 1 — the API under load-test conditions (see run-api.sh for why)
./loadtest/run-api.sh

# Terminal 2 — always smoke first
k6 run loadtest/smoke.js
k6 run --summary-export=loadtest/results/read.json loadtest/ramp-read.js
```

## Scenarios

| Script | Endpoint | Isolates |
|---|---|---|
| `smoke.js` | all four | Script correctness. 1 VU, 30s. Run before every ramp |
| `ramp-health.js` | `GET /health/live` | Process ceiling — no DB, no auth, no middleware |
| `ramp-public.js` | `GET /api/v1/public/forms/:slug` | Unauthenticated read |
| `ramp-read.js` | `GET /api/v1/forms` | Authenticated read — adds JwtAuthGuard |
| `ramp-write.js` | `POST /api/v1/public/forms/:slug/submissions` | The core write |

## Before you trust a number

`run-api.sh` is not optional. Without it:

- `THROTTLE_LIMIT` stays at 100/60s and every run flatlines at **1.67 req/s** with 429s — which
  looks like a hard capacity wall and is only the rate limiter.
- `NODE_ENV=development` means ts-node and a `pino-pretty` worker transport, so you measure the dev
  toolchain.

Each ramp prints a cleanup command in `teardown()`. The write scenario inserts one row per request.

## Caveat

k6 and the API share this machine. Measured here, k6 used ~12% CPU while the API used ~118%, so the
client was not the constraint — but on a smaller machine, or at higher VU counts, check that before
believing the number.
