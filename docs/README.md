# OpenForms backend — build documentation

These documents take the repository from the current NestJS skeleton to the MVP described in
[`../target.md`](../target.md) (PRD v4.0). They are **numbered and ordered**: each one assumes the previous ones are
done.

Every document has the same shape:

- **Why** — the PRD requirement it satisfies
- **The code** — what to create or change, in full
- **Verify** — a runnable command and the output you should see
- **If you skip this** — what breaks later

Do not advance past a `## Verify` block that fails.

**Start here:** [20 — Architecture map](./20-architecture-map.md) draws all of the below at once —
every table and foreign key, the three copies of a form schema, the six validation layers, and the
submission request end to end.

## Order

### Phase A — foundation

| # | Document | Gives you |
|---|---|---|
| 00 | [Prerequisites & dependency audit](./00-prerequisites.md) | A running Postgres, a correct `.env`, and every dependency installed up front |
| 01 | [Module layout cleanup](./01-module-layout.md) | The six modules the PRD actually calls for |
| 02 | [Config & env validation](./02-config.md) | Typed config, fail-fast on a missing secret |
| 03 | [Database, DataSource & migrations](./03-database.md) | Migration-based schema, snake_case columns |
| 04 | [Logger](./04-logger.md) | Structured JSON logs with secret redaction |
| 05 | [Request ID & HTTP logging](./05-request-context.md) | A `requestId` on every log line and error |
| 06 | [Exception handling & error envelope](./06-exceptions.md) | The one error shape every endpoint returns |

### Phase B — app shell

| # | Document | Gives you |
|---|---|---|
| 07 | [`main.ts` bootstrap](./07-bootstrap.md) | Security headers, CORS, global pipes, `/api/v1` |
| 08 | [Health module](./08-health.md) | `/health/live` and `/health/ready` |
| 09 | [Swagger / OpenAPI](./09-swagger.md) | Browsable API docs at `/api/docs` |

### Phase C — cross-cutting

| # | Document | Gives you |
|---|---|---|
| 10 | [Shared `common/` utilities](./10-common.md) | Pagination, `@CurrentUser()`, `@Public()` |
| 11 | [Rate limiting & abuse controls](./11-rate-limiting.md) | Throttling and the public-submission limit |

### Phase D — feature modules

Follows the implementation order in PRD §15.

| # | Document | Gives you |
|---|---|---|
| 12 | [Entities & first migration](./12-entities.md) | All 7 tables, indexes and constraints |
| 13 | [Auth module](./13-auth.md) | 10 auth endpoints, Argon2id, JWT + refresh rotation, Google |
| 14 | [Users & Mail modules](./14-users-mail.md) | `/users/me`, transactional email |
| 15 | [Forms module](./15-forms.md) | 7 form endpoints, ownership, publish/unpublish |
| 16 | [Schema & answer validation](./16-validation.md) | The five field types, validated server-side |
| 17 | [Submissions module](./17-submissions.md) | Public submission, idempotency, CSV export |

### Phase E — operations

| # | Document | Gives you |
|---|---|---|
| 18 | [Testing](./18-testing.md) | The PRD §15 test checklist, implemented |
| 19 | [Docker, deployment & README](./19-deployment.md) | Dockerfile, CI, a truthful README |

### Reference

| # | Document | Gives you |
|---|---|---|
| 20 | [Architecture map](./20-architecture-map.md) | Every diagram in one place: ER model, schema lifecycle, validation layers, submission sequence |
| 21 | [Dashboard & analytics](./21-dashboard.md) | `GET /dashboard` account overview and `GET /forms/:id/submissions/stats` |

## Progress checklist

Status verified against the working tree on 20 October 2026. Docs 02–08, 10, 11 and 15–17 are complete — the whole
form/submission product path works end to end. What remains is auth, users and the
operational layer. **[`PENDING.md`](./PENDING.md) is the detailed
breakdown** — per-endpoint status, known defects and the suggested work order.

- [ ] 00 Prerequisites — ~ Postgres and deps in place; stray `src/.env` not deleted
- [ ] 01 Module layout — ~ `submissions/` correct; `api-keys/`+`templates/` not deleted, `mail/`+`health/` not created
- [x] 02 Config — full Joi schema + `AppConfigService` typed getters; fails fast on a missing secret
- [x] 03 Database & migrations — `synchronize: false`, snake_case strategy, shared DataSource, 2 migrations applied
- [x] 04 Logger — pino, with `authorization`/`cookie` redaction
- [x] 05 Request context — AsyncLocalStorage + `X-Request-Id`, ahead of the body parser
- [x] 06 Exceptions — 18 error codes, domain exceptions, structured `FieldError[]`, requestId, 422 validation
- [x] 07 Bootstrap — `/api/v1` (health excluded), helmet, CORS, cookie-parser, 256 KiB limit, shutdown hooks
- [x] 08 Health — `/health/live` and `/health/ready`, outside the envelope and the HTTP log
- [ ] 09 Swagger
- [x] 10 Common utilities — decorators, envelope, validation options, `PaginationQueryDto`, `paginate()`, `UuidParam`, barrel
- [x] 11 Rate limiting — three scoped throttlers + form-wide ceiling; health exempt
- [ ] 12 Entities — ~ 4 of 7 tables, all migration-built; `AuthIdentity`/`Session`/`AuthToken` belong to doc 13
- [ ] 13 Auth — ~ register + login only; 8 endpoints missing (the secret is now real)
- [ ] 14 Users & Mail — ~ `UsersService` written but has no controller; no Mail module
- [x] 15 Forms — all 7 endpoints, ownership in every mutation predicate
- [x] 16 Validation — schema/field DTOs and `AnswerValidatorService` (44 passing tests)
- [x] 17 Submissions — all 6 routes: locked submit, idempotency, honeypot, owner reads, streamed CSV
- [ ] 18 Testing — 9 of 16 suites fail to load (Jest/ESM config); 94 tests pass
- [ ] 19 Deployment
- [ ] 21 Dashboard & analytics — `GET /dashboard` + per-form stats; neither is in PRD §12

Key: `[x]` done · `~` partially done · plain `[ ]` not started.

## Conventions used throughout

| Rule | Source |
|---|---|
| All product routes live under `/api/v1`; health routes do not | PRD §12 |
| UUID primary keys, `timestamptz`, `snake_case` columns, `lower_snake_case` enums | PRD §10 |
| Ownership goes in the mutation predicate, never a prior lookup | PRD §3 |
| Another user's private resource returns **404**, never 403 | PRD §3 |
| Never log credentials, tokens, OAuth codes or submitted answers | PRD §14 |
| DTOs whitelist properties and reject unknown ones | PRD §11 |
| Production migrates; it never uses `synchronize` | PRD §10 |

## In-depth learning guides

- [Passport.js: from your first request to confident debugging](./passportjs-master-guide.md) — line-by-line explanations of the current integration, proposed local/JWT implementations, sessions, OAuth, troubleshooting, tests, and practice labs.

- [API response format](./api-responses.md) — automatic success/error envelopes, custom messages, pagination metadata, and frontend usage.

- [Observability: Prometheus, Grafana, Loki, Alertmanager](./observability/README.md) — a 14-chapter
  series from an empty `/metrics` endpoint to a provisioned metrics, logs and alerting stack: the
  exposition format and PromQL from scratch, RED instrumentation for all 27 endpoints, database and
  domain metrics, the three infrastructure exporters ranked, dashboards and data sources as
  committed files, shipping pino's logs into Loki with Grafana Alloy, symptom-based alerting, and
  SLO burn-rate alerts.
