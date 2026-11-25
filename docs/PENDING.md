# What is pending

**Scope:** backend only. This repository contains no frontend code — only its
specifications (`frontend-spec.md`, `frontend-pages.md`, `frontend-analytics.md`).
The entire Next.js application is unstarted and is not itemised here.

**Last verified:** 14 November 2026, against the working tree at `f5ca540` —
routes read from the controllers, test results from an actual `jest` run,
schema from the running Postgres container.

## How to read this

| Document | Role |
|---|---|
| [`../target.md`](../target.md) | The PRD. Section numbers (§3, §8…) are **the requirement**. |
| [`./README.md`](./README.md) `00`–`19` | The build plan. Numbers are **the recipe**. |
| [`./22-auth-schema.md`](./22-auth-schema.md) | The auth tables, how they connect, and their known gaps. |
| **This file** | **The status.** What is done, what is broken, what is untouched. |

Documents that are now misleading and should be read with care:

- The progress checklist in [`README.md`](./README.md) has all 20 boxes
  unticked, though most of the build is finished.
- The root [`../README.md`](../README.md) describes the **superseded** v3
  product (businesses, tenants, API keys, webhooks, RBAC).
- [`12-entities.md`](./12-entities.md) predates the implementation and has
  drifted — it calls the users column `passwordHash`; it is `password`.
- §10 of [`20-architecture-map.md`](./20-architecture-map.md) is partly stale.

---

## 1. Blockers — do these first

1. **The test suite does not run.** Nine of fifteen suites fail to load. See §4.
   Until this is fixed nothing new can be tested, and auth — the least-tested,
   most security-sensitive module — cannot be covered at all.
2. **No Dockerfile, no CI** (doc 19). `docker-compose.yml` is Postgres only.

---

## 2. Status at a glance

| # | Document | Status | Why |
|---|---|---|---|
| 00 | Prerequisites | 🟢 Done | Postgres and deps in place; the stray `src/.env` is gone |
| 01 | Module layout | 🟢 Done | `api-keys/` deleted. `mail/` was never created — `notification/` fills the role |
| 02 | Config | 🟢 Done | Full Joi schema, `AppConfigService` typed getters, no `process.env` outside `src/config/` |
| 03 | Database & migrations | 🟢 Done | `synchronize: false` everywhere; 6 migrations, verified to reproduce the schema exactly; dev database baselined |
| 04 | Logger | 🟢 Done | pino, redacting `authorization` and `cookie` |
| 05 | Request context | 🟢 Done | `AsyncLocalStorage` + `X-Request-Id`, registered before the body parser |
| 06 | Exceptions | 🟢 Done | 18 error codes, structured `FieldError[]`, `requestId` on every error |
| 07 | Bootstrap | 🟢 Done | `/api/v1`, helmet, CORS with credentials, cookie-parser, 256 KiB limit |
| 08 | Health | 🟢 Done | Both probes, outside the envelope and the HTTP log |
| 09 | Swagger | 🔴 Not started | Installed; exactly one reference in `src/` (`ApiExcludeController` on health). 27 endpoints undocumented |
| 10 | Common utilities | 🟢 Done | Envelope, decorators, pagination, password + token helpers, barrel |
| 11 | Rate limiting | 🟢 Done | Six scoped throttlers: default, login, submissions, forgot-password, reset-password, resend-verification |
| 12 | Entities | 🟡 Partial | 7 tables live. `auth_identities` still missing (Google only) |
| 13 | Auth | 🟡 Partial | 10 of 12 routes. Missing: Google ×2. See §5 |
| 14 | Users & Mail | 🟢 Done | `/users/me` GET+PATCH; Resend-backed `NotificationService` |
| 15 | Forms | 🟢 Done | All 7 endpoints, ownership in every mutation predicate |
| 16 | Validation | 🟢 Done | Schema DTOs + `AnswerValidatorService` |
| 17 | Submissions | 🟢 Done | Submit with lock + idempotency + honeypot, owner reads, delete, streamed CSV |
| 18 | Testing | 🔴 Broken | Blocker 1 |
| 19 | Deployment | 🔴 Not started | Blocker 2 |

---

## 3. Endpoint scorecard

### Auth — 10 of 12 🟡

| Method | Path | Status | Notes |
|---|---|---|---|
| POST | `/auth/register` | 🟢 | User + verification token in one transaction, mail after commit |
| POST | `/auth/login` | 🟢 | Argon2id; sets the HttpOnly refresh cookie |
| POST | `/auth/refresh` | 🟢 | Cookie-only credential. **No rotation** — see §5 |
| POST | `/auth/logout` | 🟢 | Revokes the session row, clears the cookie |
| GET | `/auth/me` | 🟢 | Echoes the resolved identity; `/users/me` is the full profile |
| POST | `/auth/verify-email` | 🟢 | Single-use, row-locked |
| POST | `/auth/resend-verification` | 🟢 | **Authenticated**, unlike its neighbours |
| POST | `/auth/change-password` | 🟢 | Current-password check; revokes all sessions |
| POST | `/auth/forgot-password` | 🟢 | Neutral response for every input |
| POST | `/auth/reset-password` | 🟢 | Single-use token; revokes all sessions |
| GET | `/auth/google` | 🔴 Missing | Needs `auth_identities` + `GoogleStrategy` |
| GET | `/auth/google/callback` | 🔴 Missing | Must set the cookie and redirect to a **fixed** destination |

`/auth/change-password` is beyond the PRD's ten auth routes — it covers the
case where a signed-in user knows their password, which reset does not.

### Users — 2 of 2 🟢 · Forms — 7 of 7 🟢 · Private submissions — 4 of 4 🟢 · Public — 2 of 2 🟢 · Health — 2 of 2 🟢

All verified present in the controllers.

### Beyond the PRD

- **Templates — 5 routes** (`templates.controller.ts`). Not in the PRD. Decide
  whether to keep or drop them.
- **`NotificationController`** is an empty shell with no routes — it exposes
  `/notification` as a controller with nothing on it. Delete it; the service is
  what everything uses.

---

## 3a. Migrations — how the schema is now verified

`synchronize: false` in `data-source.options.ts`, as its own comment always
demanded. Six migrations, proven rather than assumed:

1. A scratch database was created and `migration:run` applied all six.
2. `pg_dump --schema-only` of that database was diffed against the dev database
   that `synchronize` had built — **zero structural differences**.
3. The dev database was then baselined: a `migrations` table recording the six
   as applied, so its existing data survives and `migration:run` is a no-op.
4. `migration:generate` now finds no changes, which means the entities and the
   migrations agree.

Two constraint names in the hand-written `AddAuthTokens` and `AddSessions`
files were changed to TypeORM's generated hashes (`PK_41e9ddfb…`,
`FK_085d540d…`) rather than readable ones. Readable names would have been
nicer, but they would make every future `migration:generate` propose a rename.

---

## 4. The broken test suite

```
Test Suites: 9 failed, 6 passed, 15 total
Tests:       105 passed, 105 total
```

Every failure is the same error at **import time**, not a test assertion:

> The file contains ESM syntax (import/export) that could not be executed as
> CommonJS.

`@nestjs/passport` ships ESM, and the Jest config in `package.json` uses
`ts-jest` with no `transformIgnorePatterns`, so anything that transitively
imports a guard or strategy dies before a single test runs:

| Suite | Reaches passport via |
|---|---|
| `auth.controller.spec.ts`, `auth.service.spec.ts` | directly |
| `forms.*.spec.ts`, `submissions.*.spec.ts`, `users.service.spec.ts` | their controller → `common` → guards |
| `notification.*.spec.ts` | the module graph |

The 105 passing tests are the pure-logic suites — the schema validator, the
answer validator, the common helpers — which import nothing from Nest's
runtime.

Fix is config, not code: add `transformIgnorePatterns` so `@nestjs/passport`
(and its ESM dependencies) are transformed, or move the Jest config out of
`package.json` into `jest.config.ts` where ESM handling is easier to express.

---

## 5. Auth gaps worth knowing

Full detail in [`22-auth-schema.md`](./22-auth-schema.md) §8.

- **No refresh-token rotation.** One session row per login, valid until it
  expires or is revoked. A stolen refresh cookie works for its full 30 days.
  Deliberate — the columns are a subset of the rotating design, so rotation is
  an addition rather than a rewrite.
- **Access tokens carry `sub` only.** Revoking a session stops future refreshes
  but leaves the current access token valid for the rest of its 15 minutes.
  "Log out" is eventually-consistent.
- **Soft delete defeats the FK cascade.** `UsersService.remove` soft-deletes, so
  `ON DELETE CASCADE` never fires. A deleted user keeps working tokens and
  sessions, and nothing filters on the user's `deleted_at` when redeeming them.
  **This one is a bug, not a trade-off.**
- **`VerifiedEmailGuard` does not exist.** PRD §4 requires a verified email for
  form and response management. Verification works, but nothing is gated.
  `forms.controller.ts:32` and `submissions.controller.ts:35` carry the TODOs.
  No new error class needed: `api-exception.filter.ts:48` already maps a plain
  `ForbiddenException` to `EMAIL_NOT_VERIFIED`.
- **No cleanup** for expired `auth_tokens` or `sessions` rows. Both grow
  unbounded. Not correctness-critical — the queries filter.

---

## 6. Unverified, not unbuilt

Two things are implemented but have never been proven to work:

- **That any email actually arrives.** Every test used `@example.com`
  addresses, which Resend rejects, and the send failure is swallowed by design
  (correctly — a mail outage must not fail a registration). One registration
  with a real address exercises the whole path.
- **The reset-password concurrency lock.** Sequential replay is verified; the
  `pessimistic_write` lock that enforces single-use under *simultaneous*
  redemption is not. Testing it needs the in-memory rate limiter cleared by a
  restart.

---

## 7. Suggested order

1. Fix Jest (§4) — it gates verification of everything below.
2. `VerifiedEmailGuard` — a PRD requirement, and the work is already scoped.
3. The soft-delete cascade bug (§5).
4. Google OAuth — the last two empty route bodies.
5. Swagger, then Dockerfile + CI.
