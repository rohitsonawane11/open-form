# Project status — 12 November 2026

**Verified against the working tree**, not against the docs: every claim below was
checked by reading `src/` or by running `pnpm build` / `pnpm test` / `pnpm lint` today.

Scope is **backend only**. No frontend code exists in this repository — only its
specifications (`frontend-spec.md`, `frontend-pages.md`, `frontend-analytics.md`).
The Next.js app is unstarted and is not itemised here.

| Document | Role |
|---|---|
| [`../target.md`](../target.md) | The PRD. Section numbers (§3, §8…) are **the requirement**. |
| [`./README.md`](./README.md) `00`–`21` | The build plan. Numbers are **the recipe**. |
| [`./PENDING.md`](./PENDING.md) | The previous status snapshot (17 Oct). Now partly stale — see §7. |
| **This file** | **The current status.** |

---

## 1. Headline

**24 of 27 PRD endpoints are live, plus 5 template routes beyond the PRD.**
The whole product path — register → log in → build a form → publish → public submit →
owner reads → CSV export — works end to end.

What is left is a coherent block: **the email-dependent half of auth** (verification,
password reset, Google OAuth), and **the operational layer** (Swagger, a working test
runner, Docker, CI).

```
Build   ✅ pnpm build passes
Tests   ❌ 7 of 13 suites cannot load (Jest/ESM config) — 105 tests pass
Lint    ❌ 20 errors, 3 warnings, all in 2 test files
```

---

## 2. Done

| Area | Detail |
|---|---|
| **Config** | Full Joi schema wired through `AppConfigService` typed getters. No `process.env` read outside `src/config/`. Fails fast on a missing secret. |
| **Database** | `synchronize: false` everywhere, snake_case naming strategy, shared `DataSource`, 6 CLI scripts, **4 migrations applied**. |
| **Logger** | pino, redacting `req.headers.authorization` and `req.headers.cookie`. |
| **Request context** | `AsyncLocalStorage` + `X-Request-Id` middleware, registered ahead of the body parser so even a 413 is correlatable. |
| **Exceptions** | 18 `ErrorCode`s, domain exceptions, structured `FieldError[]` preserved, `requestId` on every error, DTO validation at **422**. |
| **Bootstrap** | `app.setGlobalPrefix('api/v1')` with health excluded, helmet, CORS, cookie-parser, 256 KiB body limit, trust proxy, shutdown hooks. |
| **Health** | `/health/live` and `/health/ready` — outside the envelope and the HTTP log. |
| **Common** | Decorators, response envelope, validation options, `PaginationQueryDto`, `paginate()`, `UuidParam`, barrel export. |
| **Rate limiting** | Three scoped throttlers (default 100/min, login 10/min, submissions 10/min/IP/form) plus the form-wide ceiling. Health exempt. |
| **Forms** | All 7 endpoints. Ownership lives in every mutation predicate; `draftRevision` gives real optimistic concurrency with a 409; `publish()` runs in a transaction holding a `pessimistic_write` lock over a `structuredClone`d snapshot. |
| **Validation** | Schema/field DTOs for all five field types **and** `AnswerValidatorService` (44 passing tests). |
| **Submissions** | All 6 routes: locked submit transaction, idempotency, honeypot, owner-scoped reads, streamed CSV with formula-injection protection and a 10,000-row cap. |
| **Users** | `GET /users/me` and `PATCH /users/me` — controller is wired (`users.module.ts:9`). |
| **Templates** | 5 routes, beyond the PRD, built on request. See §6. |

### Auth — done

| Method | Path | Note |
|---|---|---|
| POST | `/auth/register` | issues tokens + refresh cookie |
| POST | `/auth/login` | Argon2id, generic failure message |
| POST | `/auth/refresh` | cookie-only credential, `OriginGuard`, rotates |
| POST | `/auth/logout` | clears the cookie (this device only — see §5) |

The four `nest g resource` placeholder routes and `GET /auth/me` are **gone**. No
`NotImplementedException` remains anywhere in `src/`.

---

## 3. Pending

### 3.1 Blockers — do these first

1. **Fix the Jest/ESM config.** Seven suites die at load with
   `Must use import to load ES Module: …/@nestjs/typeorm/dist/index.js`. These are not
   assertion failures; every suite that transitively imports `@nestjs/typeorm` or
   `@nestjs/jwt` is affected: `auth.controller`, `auth.service`, `forms.controller`,
   `forms.service`, `users.service`, `submissions.controller`, `submissions.service`.
   Node is v24.19.0; the fix is a `transformIgnorePatterns` entry or a ts-jest ESM
   setting in the `jest` block of `package.json`. **Nothing new can be tested until
   this is fixed**, and doc 18 is unreachable.
2. **Fix lint.** 20 errors in `src/modules/forms/dto/update-form.dto.spec.ts` and
   `test/validation-pipe.e2e-spec.ts` — all `no-unsafe-*` on `any`.

### 3.2 The six missing endpoints — all auth

Each needs an `auth_tokens` table and a Mail module first (`AuthIdentity` for Google).

| Method | Path | Blocked on |
|---|---|---|
| POST | `/auth/verify-email` | `auth_tokens` + Mail |
| POST | `/auth/resend-verification` | `auth_tokens` + Mail |
| POST | `/auth/forgot-password` | `auth_tokens` + Mail |
| POST | `/auth/reset-password` | `auth_tokens` + Mail |
| GET | `/auth/google` | `auth_identities` (`passport-google-oauth20` is installed and unused) |
| GET | `/auth/google/callback` | `auth_identities` |

### 3.3 Not started

| Item | Evidence |
|---|---|
| **Mail module** | No `src/modules/mail/`. Still commented out at `app.module.ts:17`. |
| **Swagger (doc 09)** | `@nestjs/swagger` installed; exactly **one** reference in `src/` (`health.controller.ts`). `main.ts:102` is a TODO. |
| **Entities `AuthIdentity` / `AuthToken` (doc 12)** | 5 tables exist. These two belong to doc 13's work. No `sessions` table **by design** — see §5. |
| **Verified-email guard** | PRD §4 requires one on form and response management. TODOs sit at `forms.controller.ts:31` and `submissions.controller.ts:34`. |
| **Testing (doc 18)** | Of PRD §15's eleven required tests, two are covered by unit specs (the five field types; CSV escaping). Ownership, publication, snapshot history and submission races have no automated test. `test/app.e2e-spec.ts` still expects `GET /` → `"Hello World!"` and fails by construction — its `AppController` was deleted. |
| **Deployment (doc 19)** | No Dockerfile, no `.dockerignore`, no CI workflow. `docker-compose.yml` provides Postgres only. Root `README.md` still describes the superseded v3 tenant/RBAC product. |
| **Dashboard (doc 21)** | `GET /dashboard` and `GET /forms/:id/submissions/stats` — neither exists; neither is in PRD §12. |

### 3.4 Quick wins, any time

- Delete the stray 0-byte `src/.env` (doc 00 says so).
- Fix or delete `test/app.e2e-spec.ts`.
- Resolve the open rate-limiting TODO at `public-forms.controller.ts:43`.

---

## 4. Known defects

| Severity | Defect | Location |
|---|---|---|
| 🟠 High | `UsersService.update` assigns `password` **straight to the column with no hashing**, relying on the caller to pre-hash. A trap once reset-password lands. | `users.service.ts:73` |
| 🟠 High | `JwtModule` is imported with no configuration; `AuthService` passes the secret per-call. Harmless today, but doc 13 should register it properly. | `auth.module.ts` |
| 🟡 Medium | `handleUniqueConstraintError` is never called from `FormsService`, so a `uq_forms_slug` collision surfaces as a **500 instead of a 409**. | `forms.service.ts` |
| 🟡 Medium | Password length disagrees across DTOs: 8–72 vs 12–128. PRD §4 says 12–128. | `create-auth.dto.ts` vs `create-user.dto.ts` |
| 🟢 Low | `publish`/`unpublish` answer **201** (Nest's POST default) for actions that create nothing. 200 would be accurate. | `forms.controller.ts` |
| 🟢 Low | Stray `console.log` bypassing the structured logger. | `database-error.helper.ts`, `update-form.dto.spec.ts` |
| 🟢 Low | Empty 0-byte `src/.env`. | `src/.env` |

### Naming drift from PRD §10

Worth deciding deliberately rather than discovering during a migration:

| PRD §10 | Code today |
|---|---|
| `users.name` | `firstName` + `lastName` |
| `users.password_hash` | `password` |
| `forms.user_id` | `createdBy` |
| — | `Form.user` (ManyToOne) and `Form.createdBy` map to the **same column** |

---

## 5. Sessions are stateless — a deliberate deviation

PRD §4 specifies a `sessions` table with hashed refresh tokens and replay detection.
Built differently, on request: the refresh token is a signed JWT (separate secret,
30 days) in an HttpOnly cookie scoped to `/api/v1/auth`. There is no server-side
session record, which means **no revocation**, **no replay detection**, password reset
cannot log out other devices, and a suspension takes up to one access-token lifetime
(15 min) to bite.

In place: CSRF protection via `OriginGuard` on refresh/logout, separate access and
refresh secrets, HttpOnly + path-scoped cookie, and no refresh token in any response body.

If revocation is later needed, the cheapest route is a `token_version` integer on
`users` that logout-all and password reset increment.

---

## 6. Templates — an addition to the PRD

Not in `target.md` at all: absent from §2's scope, §10's tables and §12's catalogue.
`POST /templates`, `GET /templates` (paginated, `?category=`, allowlisted sort),
`GET|PATCH|DELETE /templates/:templateId`. Creating a form from one reuses `POST /forms`
with an optional `templateId`, deep-cloning schema and settings into a new draft — no
ongoing link.

**Open decision:** the catalogue is shared and writable by any authenticated user. There
is no owner column and no role concept (PRD §3 rules out RBAC), so one user can edit or
delete a template every other user sees. Options: an `is_admin` flag, or a `created_by`
column making templates per-user.

---

## 7. Docs that are now stale

- **`PENDING.md` §4 "Not started"** contradicts its own §1 table. It says submissions,
  migrations, rate limiting, request IDs and the `/api/v1` prefix are unbuilt. All five
  are done. Its §3 blocker list and §2 "routes to remove" are likewise fixed.
- **`README.md` progress checklist** leaves 12/14 and the users controller unticked; the
  controller is wired. Its `01` line says `templates/` should be deleted — it is a
  deliberate feature.
- **Root `README.md`** describes the superseded v3 product (businesses, tenants, API
  keys, webhooks, RBAC) and links three files that do not exist. Doc 19 §7 holds its
  replacement.
- **`frontend-spec.md:463`** says DTO validation returns 400. It returns **422**.

### Unresolved specification conflicts

Decide these before writing the affected code — do not assume one side.

1. **Two response envelopes.** PRD §12 / docs 06, 09 specify
   `{statusCode, code, message, requestId, errors?}`. `api-responses.md`,
   `frontend-spec.md` §4.1 and `submissions-api.md` specify `{success, message, meta, data}`.
   **The code implements the second**, and the frontend spec is built on it.
2. **CSV formula neutralization** — tab prefix (`17-submissions.md:406`) vs single-quote
   prefix (`submissions-api.md:183`).
3. **Submission receipt field** — `message` (doc 17) vs `successMessage`
   (`submissions-api.md`, `frontend-spec.md`).
4. **A 26th endpoint** — `frontend-analytics.md:108` proposes
   `GET /forms/:formId/submissions/stats`, not in PRD §12. That UI is mocked until it exists.
5. **`monorepo-multitenant-setup.md`** proposes re-introducing tenancy. It self-declares
   the conflict at line 5 and is **not** part of this MVP.

---

## 8. Suggested order

| Step | Work | Doc |
|---|---|---|
| 1 | Fix the Jest/ESM config so the suite runs; clear the 20 lint errors | — |
| 2 | `AuthIdentity` + `AuthToken` entities, then `migration:generate` | 12 |
| 3 | Mail module | 14 |
| 4 | Auth: verify-email, resend, forgot/reset password, Google ×2 | 13 |
| 5 | The verified-email guard on forms and submissions | 13 |
| 6 | Swagger | 09 |
| 7 | The PRD §15 test suite | 18 |
| 8 | Dockerfile, CI, replacement README | 19 |
