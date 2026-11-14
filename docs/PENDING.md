# What is pending

**Scope:** backend only. This repository contains no frontend code — only its
specifications (`frontend-spec.md`, `frontend-pages.md`, `frontend-analytics.md`).
The entire Next.js application is unstarted and is not itemised here.

**Last verified:** 17 October 2026, against the working tree.

## How to read this

| Document | Role |
|---|---|
| [`../target.md`](../target.md) | The PRD. Section numbers (§3, §8…) are **the requirement**. |
| [`./README.md`](./README.md) `00`–`19` | The build plan. Numbers are **the recipe**. |
| **This file** | **The status.** What is done, what is half-done, what is untouched. |

This file supersedes two things that are now misleading:

- The progress checklist in [`README.md`](./README.md) has all 20 boxes unticked, even
  though the Forms module and the response envelope are finished.
- The root [`../README.md`](../README.md) says *"No feature of the product below is
  implemented yet"* and describes the **superseded** v3 product (businesses, tenants,
  API keys, webhooks, RBAC). Ignore it until doc 19 replaces it.
- §10 of [`20-architecture-map.md`](./20-architecture-map.md) is a genuine gap list but
  is partly **stale**: it says `SubmissionsController` is untouched `nest g resource`
  output and `CreateSubmissionDto` is `{}`. Both have since been written properly.

---

## 1. Status at a glance

| # | Document | Status | Why |
|---|---|---|---|
| 00 | Prerequisites | 🟡 Partial | Postgres and deps are in place. Stray empty `src/.env` still present. |
| 01 | Module layout | 🟡 Partial | `submissions/`, `health/` and `templates/` are correct; `api-keys/` deleted. Only `mail/` still to create (doc 14). |
| 02 | Config | 🟢 Done | Full Joi schema wired, plus `AppConfigService` with typed getters. No `process.env` read outside `src/config/`. |
| 03 | Database & migrations | 🟢 Done | `synchronize: false` everywhere, snake_case strategy, shared DataSource, 6 CLI scripts, 2 migrations applied. |
| 04 | Logger | 🟢 Done | pino configured with `authorization`/`cookie` redaction. Differs from the doc (which prescribes a `ConsoleLogger` subclass) but satisfies the requirement. |
| 05 | Request context | 🟢 Done | `AsyncLocalStorage` context + `X-Request-Id` middleware, registered before the body parser so even a 413 is correlatable. |
| 06 | Exceptions | 🟢 Done | 18 `ErrorCode`s, domain exceptions, structured `FieldError[]` preserved, `requestId` on every error, validation at 422. Keeps the existing envelope (see §7.1). |
| 07 | Bootstrap | 🟢 Done | `/api/v1` with health excluded, helmet, CORS, cookie-parser, 256 KiB limit, trust proxy, shutdown hooks. Swagger left to doc 09. |
| 08 | Health | 🟢 Done | Both probes live, outside the envelope and the HTTP log. |
| 09 | Swagger | 🔴 Not started | `@nestjs/swagger` installed, zero references in `src/`. |
| 10 | Common utilities | 🟢 Done | Decorators, envelope, validation options, plus `PaginationQueryDto`, `paginate()`, `UuidParam` and a barrel. 13 passing tests. |
| 11 | Rate limiting | 🟢 Done | Three scoped throttlers (default 100/min, login 10/min, submissions 10/min/IP/form) + the form-wide ceiling. Health exempt. |
| 12 | Entities | 🟡 Partial | 5 tables; `users` gained `email_verified_at` + `status`. **No `sessions` table by design** (§10). Missing `AuthIdentity`/`AuthToken` for verification, reset and Google. |
| 13 | Auth | 🟡 Partial | 4 of 10: register, login, refresh, logout — stateless cookie sessions (see §10). Stub routes deleted. Missing: verify-email, resend, forgot/reset password, Google ×2. |
| 14 | Users & Mail | 🟡 Partial | `/users/me` GET+PATCH done. Mail module still missing. |
| 15 | Forms | 🟢 Done | All 7 endpoints, with ownership in every mutation predicate. |
| 16 | Validation | 🟢 Done | Part 1 (schema/field DTOs) and part 2 (`AnswerValidatorService`, 44 passing tests). Spec: [`answer-validator-pseudocode.md`](./answer-validator-pseudocode.md). |
| 17 | Submissions | 🟢 Done | All 6 routes live: submit with lock + idempotency + honeypot, owner reads, delete, streamed CSV. |
| 18 | Testing | 🔴 Broken | Half the suite cannot even load — see §5. |
| 19 | Deployment | 🔴 Not started | No Dockerfile, no CI workflow. |

---

## 2. Endpoint scorecard

All 27 routes from PRD §12. No `/api/v1` prefix is applied today, so the paths that do
exist serve one level up from where they should.

### Auth — 4 of 10

| Method | Path | Status | Where |
|---|---|---|---|
| POST | `/auth/register` | 🟢 Works | issues tokens + refresh cookie |
| POST | `/auth/login` | 🟢 Works | Argon2id, generic failure message |
| POST | `/auth/refresh` | 🟢 Works | cookie-only credential, OriginGuard, rotates |
| POST | `/auth/logout` | 🟢 Works | clears the cookie (this device only — see §10) |
| GET | `/auth/google` | 🔴 Missing | needs `auth_identities` |
| GET | `/auth/google/callback` | 🔴 Missing | needs `auth_identities` |
| POST | `/auth/verify-email` | 🔴 Missing | needs `auth_tokens` + Mail |
| POST | `/auth/resend-verification` | 🔴 Missing | needs `auth_tokens` + Mail |
| POST | `/auth/forgot-password` | 🔴 Missing | needs `auth_tokens` + Mail |
| POST | `/auth/reset-password` | 🔴 Missing | needs `auth_tokens` + Mail |

### Users — 2 of 2

| Method | Path | Status | Where |
|---|---|---|---|
| GET | `/users/me` | 🟢 Works | `users.controller.ts` — omits password and normalizedEmail |
| PATCH | `/users/me` | 🟢 Works | display name only; email/password rejected by the whitelist |

### Forms — 7 of 7

| Method | Path | Status | Where |
|---|---|---|---|
| POST | `/forms` | 🟢 Works | `forms.service.ts:49` |
| GET | `/forms` | 🟢 Works | `forms.service.ts:65` — search, pagination, allowlisted sort |
| GET | `/forms/:formId` | 🟢 Works | `forms.service.ts:97` |
| PATCH | `/forms/:formId` | 🟢 Works | `forms.service.ts:106` — ownership + revision in one predicate |
| DELETE | `/forms/:formId` | 🟢 Works | `forms.service.ts:171` — soft delete |
| POST | `/forms/:formId/publish` | 🟢 Works | `forms.service.ts:195` — transaction + row lock |
| POST | `/forms/:formId/unpublish` | 🟢 Works | clears the snapshot, keeps `publicationVersion` |

### Private submissions — 4 of 4

| Method | Path | Status | Where |
|---|---|---|---|
| GET | `/forms/:formId/submissions` | 🟢 Works | paginated, UTC date filtered, owner scoped |
| GET | `/forms/:formId/submissions/export` | 🟢 Works | streamed CSV, formula-injection safe, 10,000 cap |
| GET | `/forms/:formId/submissions/:submissionId` | 🟢 Works | renders from the row's own snapshot |
| DELETE | `/forms/:formId/submissions/:submissionId` | 🟢 Works | ownership in the DELETE predicate |

### Public — 2 of 2

| Method | Path | Status | Where |
|---|---|---|---|
| GET | `/public/forms/:slug` | 🟢 Works | `forms.service.ts:271` |
| POST | `/public/forms/:slug/submissions` | 🟢 Works | `submissions.service.ts` — locked transaction |

### Health — 2 of 2

| Method | Path | Status | Where |
|---|---|---|---|
| GET | `/health/live` | 🟢 Works | `health.controller.ts` — no I/O, always 200 |
| GET | `/health/ready` | 🟢 Works | `health.controller.ts` — `SELECT 1` behind a 2 s timeout, 503 when down |

### Routes that exist but are not in the PRD — remove these

Four nest-cli stubs are live and JWT-guarded, each returning a placeholder string:

| Method | Path | Returns |
|---|---|---|
| GET | `/auth` | `"This action returns all auth"` (`auth.controller.ts:43`) |
| GET | `/auth/:id` | `"This action returns a #… auth"` (`auth.controller.ts:48`) |
| PATCH | `/auth/:id` | `"This action updates a #… auth"` (`auth.controller.ts:53`) |
| DELETE | `/auth/:id` | `"This action removes a #… auth"` (`auth.controller.ts:58`) |

`GET /auth/me` (`auth.controller.ts:38`) also exists. It echoes the JWT payload without a
database read and is replaced by `GET /users/me` in the PRD.

**Totals: 21 of 27 PRD endpoints implemented. 0 stubbed. 6 missing — all auth: Google ×2, verify-email, resend-verification, forgot-password, reset-password.**

Plus **5 template routes beyond the PRD** — see §9.

No `NotImplementedException` remains anywhere in `src/`.

---

## 3. Blockers — do these first

1. **Fix the Jest config.** Nine of sixteen suites cannot load (§5). Until this is
   fixed, nothing new can be tested, and doc 18 is unreachable.
2. **The remaining five entities + a first migration** (docs 12, 03). Submissions, auth
   sessions and tokens all need tables. `synchronize` must go before anything deploys.
4. **`/api/v1` prefix and security middleware** (doc 07). Every path in §2 is currently
   served at the wrong URL, and the frontend spec already notes it is working around this.

---

## 4. Per-area detail

### Done, verified

- **Response envelope** — `common/interceptors/response.interceptor.ts` and
  `common/filters/api-exception.filter.ts`, registered globally by
  `common/api-response.module.ts`. Handles `StreamableFile` passthrough and bodyless
  204/304.
- **Validation policy** — `common/pipes/validation.options.ts`: `whitelist`,
  `forbidNonWhitelisted`, `transform`, and values stripped from error output so a
  password never echoes back. This is what stops a client smuggling `userId` into a DTO.
- **Logging** — pino in `src/app.module.ts`, redacting `req.headers.authorization` and
  `req.headers.cookie`.
- **Forms module** — the strongest part of the codebase, and now complete. Ownership lives
  in the mutation predicate, `draftRevision` gives real optimistic concurrency with a 409,
  `publish()` runs inside a transaction holding a `pessimistic_write` lock with a
  `structuredClone`d snapshot, and `unpublish()` clears that snapshot while deliberately
  keeping `publicationVersion` — resetting it would let a client cached at version 3
  submit against a different definition that later happens to be numbered 3 again.
- **Schema validation** — `form-schema.validator.ts` (`validateFormSchema`,
  `validateForPublication`), `form-limits.ts` (all PRD §6 limits), and the five field
  DTOs under `dto/fields/` discriminated on `type`.

### Partial

**Auth** — `validateUser`, `login` and `register` are real. Everything else in PRD §4 is
absent: no sessions, no refresh rotation or replay detection, no email verification, no
password reset, no Google OAuth (`passport-google-oauth20` is installed and unused).
`auth.service.ts:56-70` holds four nest-cli stubs, exposed as live routes.
`entities/auth.entity.ts` is an empty unused class.

**Users** — `UsersService` is complete and tested, but `users.module.ts` declares
`controllers: []`, so neither `/users/me` route exists. Note `users.service.ts:75-76`
assigns `updateUserDto.password` **straight to the column with no hashing** — it depends
entirely on callers pre-hashing. That is a trap worth closing when the controller lands.

**Exceptions** — the filter works but reads only `details.message`, so the structured
`errors: FieldError[]` that PRD §12 and the 422 answer-validation contract depend on is
flattened to strings and lost. `submissions-api.md:232-234` flags this as the thing to fix
while building submissions.

**Validation** — part 1 is done. `AnswerValidatorService` (doc 16 part 2) — the thing that
actually checks a submitted answer against the published snapshot — does not exist, and
is the hard half.

### Not started

- **Submissions** — `submission.entity.ts` is `export class Submission {}`. There is no
  `SubmissionIdempotency` entity. All five service methods throw. The controllers, DTOs
  and route ordering (`export` registered before `:submissionId`) are already correct, so
  this is body-only work: the submit transaction, idempotency, honeypot, the answer
  validator and the CSV writer.
- **Entities** — `User` and `Form` only. Missing `AuthIdentity`, `Session`, `AuthToken`,
  `Submission`, `SubmissionIdempotency`.
- **Migrations** — none. `src/database/database.module.ts:26` is
  `synchronize: !isProduction`, which means dev auto-syncs and **production has no schema
  path at all**. PRD §10 and `docs/README.md` both forbid this.
- **Config** — `src/config/env.validation.ts` defines ~25 variables (JWT secrets, Argon2
  costs, cookie settings, Google OAuth, TTLs) and **is imported nowhere**.
  `src/app.module.ts` declares its own inline Joi schema covering only `NODE_ENV`, the
  six `DB_*` vars and `LOG_LEVEL`. `.env.example` matches the smaller set. This is the
  direct cause of the hard-coded secrets below.
- **Mail** — no module; commented out at `src/app.module.ts:76`.

- **Swagger, rate limiting** — both packages installed, zero references. The PRD §8 limit
  of ten submissions/minute/IP/form is a TODO at `public-forms.controller.ts:43`.
- **Request ID** — never generated, although the error envelope reserves a slot for it.
- **Verified-email guard** — PRD §4 requires one on form and response management. TODOs
  sit at `forms.controller.ts:31` and `submissions.controller.ts:34`.
- **Deployment** — no Dockerfile, no `.dockerignore`, no CI workflow. `docker-compose.yml`
  provides Postgres only.


---

## 5. Test suite status

```
pnpm build   ✅ passes
pnpm test    ❌ 7 of 13 suites fail to load — 105 tests run
pnpm lint    ❌ 21 errors in 3 files (auth stubs, update-form.dto.spec, a e2e spec)
```

The seven failures are **not assertion failures**. Every suite that transitively imports
`@nestjs/typeorm` dies at load:

```
Must use import to load ES Module:
  node_modules/.../@nestjs/typeorm/dist/index.js
```

Failing: `auth.controller`, `auth.service`, `forms.controller`, `forms.service`,
`users.service`, `submissions.controller`, `submissions.service`, `api-keys.controller`,
`templates.controller`. Nine rather than seven because `SubmissionsService` now imports
`@nestjs/typeorm`, pulling its two boilerplate specs into the same fault — the same root
cause, not a new one. This takes down `users.service.spec.ts`, 137 lines.
Node is v24.19.0; the fix is a `transformIgnorePatterns` entry or a ts-jest ESM setting in
the `jest` block of `package.json`.

Of the 16 specs, six are real: `answer-validator.service.spec.ts` (44 tests) and
`csv-export.service.spec.ts` (30) — both run because neither service takes a repository —
plus `users.service.spec.ts`,
`form-schema.validator.spec.ts`, `update-form.dto.spec.ts` and `password.helper.spec.ts`.
The other ten are ~18-line `should be defined` boilerplate that would fail at dependency
injection anyway, since they provide bare services with no repository.

Under `test/`, `response-envelope.e2e-spec.ts` (264 lines) and `validation-pipe.e2e-spec.ts`
(77 lines) are real. `app.e2e-spec.ts` still expects `GET /` → `"Hello World!"`; the
`AppController` it tests was deleted, so it fails by construction.

Of the eleven tests required by PRD §15, two are covered by unit specs: the five field
types, and CSV escaping/formula protection. Ownership, publication, snapshot history and
submission races were verified by hand against Postgres but have no automated test yet —
they need the e2e harness from doc 18.

---

## 6. Known defects

| Severity | Defect | Location |
|---|---|---|
| 🟠 High | `JwtModule` is still imported with no configuration; `AuthService` passes the secret per-call instead. Harmless today, but doc 13 should register it properly. | `auth.module.ts:13` |
| 🟡 Medium | `handleUniqueConstraintError` is never called from `FormsService`, so a `uq_forms_slug` collision surfaces as a 500 instead of a 409. | `forms.service.ts` |
| 🟢 Low | `publish` and `unpublish` answer 201 (Nest's POST default) for actions that create nothing. Consistent with each other; 200 would be more accurate. | `forms.controller.ts` |
| 🟡 Medium | Password length disagrees across DTOs: 8–72 vs 12–128. PRD §4 says 12–128. | `create-auth.dto.ts:26-27` vs `create-user.dto.ts:29` |
| 🟢 Low | Stray `console.log` bypassing the structured logger. One removed with the 413 fix; these remain. | `database-error.helper.ts:10`, 6× in `update-form.dto.spec.ts` |
| 🟢 Low | Empty 0-byte `src/.env`; doc 00 says delete it. | `src/.env` |

### Naming drift from PRD §10

Worth deciding deliberately rather than discovering during the first migration:

| PRD §10 | Code today |
|---|---|
| `users.name` | `firstName` + `lastName` |
| `users.password_hash` | `password` |
| `users.email_verified_at` | *absent* |
| `users.status` | *absent* |
| `forms.user_id` | `createdBy` |
| — | `Form.updatedBy` is an untyped `@Column()` beside a `uuid` `createdBy` |
| — | `Form.user` (ManyToOne) and `Form.createdBy` map to the **same column** |

---

## 9. Templates — an addition to the PRD

Not in `target.md` at all: absent from §2's scope, §10's seven tables and §12's
catalogue. Built deliberately on request.

| Method | Path | |
|---|---|---|
| POST | `/templates` | create |
| GET | `/templates` | list — paginated, `?category=`, allowlisted sort |
| GET | `/templates/:templateId` | read |
| PATCH | `/templates/:templateId` | update |
| DELETE | `/templates/:templateId` | soft delete, 204 |

Creating a form from one reuses `POST /forms` with an optional `templateId`, which
deep-clones the template's schema and settings into a new draft — no ongoing link, so
editing a template never changes forms already created from it. Template schemas go
through the same `validateFormSchema()` the forms module uses.

**Open decision:** the catalogue is shared and writable by any authenticated user. There
is no owner column and no role concept (PRD §3 rules out RBAC), so one user can edit or
delete a template every other user sees. Options are an `is_admin` flag on users, or a
`created_by` column making templates per-user.

**Docs that still contradict this and need amending:** `01-module-layout.md` (says
`rm -rf src/modules/templates`), `20-architecture-map.md` §10 (lists it as leftover
scaffolding), and `target.md` itself (§2/§10/§12 should name templates so the PRD stays
the source of truth).

## 7. Specification conflicts

These are unresolved contradictions **between documents**. Each needs a decision before
the affected code is written — do not assume one side.

1. **Two response envelopes.** PRD §12, doc 06 and doc 09 specify
   `{statusCode, code, message, requestId, errors?}`. `api-responses.md`,
   `frontend-spec.md` §4.1 and `submissions-api.md` specify
   `{success, message, meta, data}` with field errors flattened into `meta.errors`.
   **The code implements the second.** The frontend spec is already built on it.
2. **Owner column** — `user_id` (PRD §10, docs 12/15/17) vs `createdBy`
   (`submissions-api.md:18` and the code).
3. **CSV formula neutralization** — tab prefix (`17-submissions.md:406`) vs single-quote
   prefix (`submissions-api.md:183`).
4. **Submit-flow ordering** — doc 17 takes the row lock first, then checks publication,
   honeypot, version and validity. `submissions-api.md:75-80` validates before locking.
   Doc 17's order is the one PRD §8 requires.
5. **Submission receipt field** — `message` (doc 17) vs `successMessage`
   (`submissions-api.md`, `frontend-spec.md`).
6. **Root `README.md`** describes the superseded tenant/RBAC product and links three files
   that do not exist: `docs/architecture.md`, `docs/tenancy.md`, `docs/roadmap.md`.
   Doc 19 §7 contains its replacement.
7. **`monorepo-multitenant-setup.md`** proposes re-introducing tenancy. It self-declares
   the conflict at line 5 and is **not** part of this MVP.
8. **Ports** are now settled in code: API 3000, frontend 3100 via `FRONTEND_URL`, matching
   `frontend-spec.md` rather than doc 02's commented-out 3001.
9. **A 26th endpoint** — `frontend-analytics.md:108` proposes
   `GET /forms/:formId/submissions/stats`, which is not in PRD §12. That doc states the UI
   is mocked until it exists.


---

## 8. Suggested order

Doc numbering, adjusted for what is already built. Forms is well past doc 15, so the
foundation docs it skipped need backfilling.

| Step | Work | Doc |
|---|---|---|
| 1 | Fix the Jest/ESM config so the suite runs | — |
| 2 | The three remaining entities, then `migration:generate` | 12 |
| 3 | Auth: sessions, refresh rotation, verification, reset, Google | 13 |
| 4 | `UsersController` + Mail module | 14 |
| 5 | Swagger | 09 |
| 6 | The PRD §15 test suite | 18 |
| 7 | Dockerfile, CI, replacement README | 19 |

DTO validation now returns **422**, not 400 — `frontend-spec.md:463` says 400 and needs
updating.

**Quick wins, any time:** remove the four placeholder auth routes, strip the stray `console.log`s,
delete the empty `src/.env`, and fix `test/app.e2e-spec.ts`.

## 10. Sessions are stateless — a deliberate deviation from PRD §4

PRD §4 specifies a `sessions` table: *"Refresh session: 30 days; hash stored in
database… Rotate refresh token on use and detect replay."* Built differently, on request.

The refresh token is a signed JWT (separate secret, 30 days) held in an HttpOnly cookie
scoped to `/api/v1/auth`. There is **no server-side session record**, which means:

- **No revocation.** A refresh token is valid for its full 30 days. Logout clears the
  cookie on that device only — a copy taken elsewhere keeps working.
- **No replay detection.** Rotation happens (a new cookie on every refresh) but the
  previous token is not invalidated, so reuse is undetectable.
- **Password reset cannot log out other devices**, contrary to PRD §4.
- **Suspension is delayed.** `users.status` is checked on refresh, not per request, so a
  suspended account keeps working for up to one access-token lifetime (15 minutes).

What is in place: CSRF protection via `OriginGuard` on refresh/logout, separate access and
refresh secrets, HttpOnly + path-scoped cookie, and no refresh token in any response body.

**If revocation is later needed**, the cheapest route is a `token_version` integer on
`users`: the refresh JWT carries the version, logout-all and password reset increment it.
That restores revocation without a sessions table.

