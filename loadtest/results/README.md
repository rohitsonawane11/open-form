# Results

Two runs of the same suite, differing in one variable — see
[`../../docs/observability/load-testing.md`](../../docs/observability/load-testing.md) §3 and §6.

| Directory | `THROTTLE_TTL_SECONDS` | Status |
|---|---|---|
| `ttl60/` | 60 (the `.env` value) | **Superseded.** The rate limiter's hit-array scan dominated CPU, so reads are understated 3–4× |
| `ttl1/`  | 1 | **Current.** `run-api.sh` sets this |

`ttl60/read-pool30.json` is the pool experiment: the same read ramp with `extra.max` at 30 instead of
10, which changed nothing and is how the pool was ruled out as the bottleneck.
