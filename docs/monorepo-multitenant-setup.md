# OpenForms setup guide — foundation and phase one

Status: proposed implementation plan, not a record of completed setup.

This guide follows your requested pnpm monorepo, retains the tenant and templates modules, and includes multi-tenancy. The current `target.md` v4 explicitly excludes tenancy. Treat the tenant design below as a proposed change to that PRD; do not silently mix its user-only data model with this one. Existing `docs/00`–`19` remain useful for backend details, but their ownership queries and module-cleanup instructions need adapting.

Defaults assumed here: one PostgreSQL database with `tenant_id` on tenant-owned records; registration creates a personal tenant and OWNER membership. These choices were not explicitly selected. Phase one means authentication, workspace authorization and private draft-form CRUD. Publication, public submissions and the complete builder follow afterward.

## 1. Record the starting point

Run from the `open-form` repository, not the adjacent portfolio repository:

```bash
pwd
git status --short
node --version
pnpm --version
docker compose version
pnpm list --depth=0
```

There are already local source changes, installed dependencies, Docker configuration and extensive documentation. Save your current work in a reviewed commit or backup before moving files. Do not reset the repository, overwrite existing modules or regenerate the Nest application.

Pin a working Node version and the exact pnpm version in `.nvmrc` and the root `packageManager` field. Audit installed peer dependencies before upgrades; keep the existing lockfile. Record baseline build/test failures so restructuring does not conceal them.

**Done when:** current work is recoverable and toolchain versions are recorded.

## 2. Convert the existing project into a workspace

Target structure:

```text
open-form/
  apps/
    api/                  # existing Nest application
    web/                  # Next.js application, added later
  packages/
    types/                # shared response and schema types
    validation/           # framework-independent validation
  docs/
  docker-compose.yml
  package.json
  pnpm-lock.yaml
  pnpm-workspace.yaml
  target.md
```

After reviewing the file inventory, move the existing API files:

```bash
mkdir -p apps/api packages/types/src packages/validation/src
mv src test nest-cli.json tsconfig.json tsconfig.build.json eslint.config.mjs apps/api/
mv package.json apps/api/package.json
```

Keep `.git`, `.gitignore`, `.prettierrc`, Docker Compose, docs and the lockfile at the root. Do not move `node_modules` or `dist`; reinstall and rebuild after configuration is updated. Check any other root files for API-specific paths before moving them.

Rename the API package to `@openforms/api`. Create a private root `package.json` with these scripts and your actual pinned `packageManager` version:

```json
{
  "name": "openforms",
  "private": true,
  "scripts": {
    "dev:api": "pnpm --filter @openforms/api start:dev",
    "build": "pnpm -r --if-present build",
    "lint": "pnpm -r --if-present lint",
    "test": "pnpm -r --if-present test",
    "test:e2e": "pnpm --filter @openforms/api test:e2e"
  }
}
```

Add workspace globs to `pnpm-workspace.yaml`, preserving its existing `allowBuilds` entries:

```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

Update documentation commands, CI working directories, asset paths, migration paths and environment-file paths for `apps/api`. Run `pnpm install` from the root and review the lockfile diff. Do not delete the lockfile to fix resolution errors.

**Done when:** `pnpm --filter @openforms/api build` resolves and builds the moved application.

## 3. Set up shared packages only for real shared code

Give each shared package its own private `package.json`, unique name (`@openforms/types`, `@openforms/validation`), TypeScript configuration, build script and explicit exports for compiled JavaScript/declarations in `dist`. Choose a module format compatible with the API and frontend. Add `src/index.ts` as the public entry point.

Use `workspace:*` for dependencies between local packages. Build dependencies before consumers; the recursive workspace build follows the dependency graph. Development needs shared-package watch builds if consumers load compiled output.

Keep Nest entities, secrets, repositories and decorator-based DTO classes in the API. Shared validation should accept plain values and run without Nest or database imports. Do not maintain two independent definitions of form constraints.

**Done when:** both packages build and a consumer can import their exported entry points without a source-path alias hack.

## 4. Configure local services and environment loading

Reuse the existing PostgreSQL Compose service:

```bash
docker compose up -d postgres
docker compose ps
```

Keep local development ports bound to localhost. Preserve the database volume; changing Compose credentials does not change credentials in an initialized database. Resolve credential mismatches deliberately instead of deleting the volume.

Create a committed `apps/api/.env.example` with placeholders matching the application's actual config keys. Include database host/port/name/user/password, API port, allowed frontend origin, JWT secret and mail settings. Copy it to a git-ignored local `.env` and fill real local values. Never copy real secrets into the example.

Use API port 3001 and reserve 3000 for Next.js. When the API runs on the host, the database host is `127.0.0.1`; when both run in Compose, use the database service name. Configure application and migration CLI environment loading explicitly: starting from the workspace root must not accidentally select a different `.env`.

Validate required values at startup. Reuse the installed Nest config integration; do not copy version-incompatible configuration examples. Add a development mailbox or SMTP test service when implementing verification emails.

**Done when:** API startup succeeds with valid config and fails clearly for missing required values. Database readiness performs a real query.

## 5. Complete the foundation

Adapt existing guides `02-config.md` through `11-rate-limiting.md` to the new paths:

1. Configure TypeORM using validated settings and `synchronize: false`.
2. Provide a migration DataSource using the same database settings as the application. Verify source and compiled entity/migration paths separately.
3. Add structured logs and request IDs. Redact passwords, cookies, authorization headers and tokens; avoid logging form answers.
4. Use one documented success/error contract. Inspect existing interceptors and filters before adding another layer.
5. Enable DTO validation, unknown-property rejection, bounded request bodies, security headers and explicit CORS origins.
6. Expose `/api/v1` product routes. Choose one health-route convention, document it and use it consistently in tests and deployment probes.
7. Add process liveness and database readiness routes. Restrict production Swagger exposure as appropriate.
8. Configure rate limits and trusted proxy handling. In-memory limits are suitable only for a single instance.

A TypeORM subscriber is not a universal tenant-query filter: raw SQL, query builders and repository operations need explicit authorization. Do not claim automatic isolation from a subscriber alone.

**Done when:** malformed requests are rejected, readiness detects database failure, logs omit secrets and the API builds.

## 6. Define tenant ownership before creating migrations

Use these proposed boundaries:

| Table | Ownership and constraints |
|---|---|
| users | Global identity; normalized email unique |
| tenants | Workspace identity and display name |
| memberships | Tenant/user foreign keys; unique `(tenant_id, user_id)`; OWNER initially |
| sessions, auth_tokens, auth_identities | User-owned identity/session data |
| forms | `tenant_id`, creator ID, UUID, draft data and revision |
| templates | Tenant-owned for this phase; no public catalogue yet |
| submissions | Later: tenant ID and parent form ID, with a tenant-qualified foreign key |

Add a unique `(tenant_id, id)` constraint on forms to support composite references. Index tenant-scoped lists such as `(tenant_id, updated_at, id)`. For future submissions, reference `(tenant_id, form_id)` to `(tenant_id, id)` on forms so the database rejects cross-tenant associations.

Keep global identity tables separate from tenant-owned content. Document deletion rules explicitly. Do not add invitations or workspace switching UI in phase one; membership records preserve that option for later.

For existing data, use a staged migration: create personal tenants/memberships, add nullable tenant columns, backfill from the existing owner, verify every row, then add foreign keys and NOT NULL constraints. Rehearse on a disposable copy before applying to valuable data.

**Done when:** the reviewed migration works on an empty database and on representative existing data without losing ownership.

## 7. Implement registration and sessions

1. Validate and normalize registration input; hash passwords with the configured password hasher.
2. In one transaction create the user, personal tenant, OWNER membership and hashed email-verification token.
3. Send verification mail after commit; preserve the account and allow resend if delivery fails.
4. Implement login, short-lived access tokens, rotating refresh sessions and logout. Store refresh-token hashes and handle replay.
5. Implement single-use verification/reset tokens, expiration and session revocation after password reset.
6. Keep refresh cookies HttpOnly and Secure in production, with CSRF/Origin controls suited to deployment. Never put tokens in redirect URLs.
7. Implement `/users/me` and return only safe profile/workspace information.

Use the existing Passport work rather than rebuilding it. If Google login remains part of phase one, create the personal tenant in the same new-user transaction and resolve existing identities by provider subject; do not auto-link accounts solely by matching email.

**Done when:** registration is atomic, duplicate normalized email is handled, verification works, logout revokes the session and secret hashes never appear in responses.

## 8. Enforce tenant authorization

For private routes, use this sequence:

```text
authenticate session → resolve requested tenant → check active membership
→ verify account and operation permission → run tenant-scoped database operation
```

The client may nominate a tenant through a route or header, but that value never proves membership. Resolve the user's personal tenant server-side when none is selected. Check membership from trusted server state on each request; do not rely solely on a long-lived token claim.

Require a tenant context argument in all tenant-owned service/repository methods. Scope reads and mutations by both resource ID and tenant ID. Reject missing context; never fall back to an unscoped query. Return 404 for inaccessible private resources.

For example, an update predicate must include the tenant and revision:

```sql
UPDATE forms
SET title = $1, draft_revision = draft_revision + 1
WHERE id = $2 AND tenant_id = $3 AND draft_revision = $4
RETURNING id, title, draft_revision;
```

The tenant parameter comes from validated membership. If no row changes, use a tenant-scoped existence check to distinguish a missing resource from a revision conflict. Raw SQL, exports and future background jobs follow the same scoping rule.

**Done when:** two users in different tenants cannot read or modify each other's data, even using valid resource UUIDs and forged tenant headers.

## 9. Build the first feature: private draft forms

Implement tenant-scoped create/list/detail/update/delete for forms. Derive tenant and creator IDs from trusted context; reject those fields in request bodies. Use UUID validation instead of numeric coercion.

Support bounded pagination, allowlisted sort fields and draft revisions. A stale revision returns 409. Validate stored schema structure and bounds, even before publication exists.

Keep the templates module as requested. Either leave its controller unregistered until implemented, or implement tenant-scoped template CRUD with the same authorization and validation. Do not expose generated stub endpoints as finished functionality. Keep unrelated API-key and response stubs out of the public route surface until implemented.

**Done when:** a verified user can manage a draft inside their workspace and every operation is covered by tenant-isolation checks.

## 10. Add the minimum frontend

After the API contract is stable, scaffold Next.js into `apps/web` using a deliberately selected version compatible with the pinned toolchain. Name the package `@openforms/web` and use port 3000.

Implement registration, verification feedback, login and My Forms before the visual builder. Share response types and schema validation where useful. Keep access tokens in memory for the selected auth design, serialize refresh requests and clear user/tenant caches on account changes.

Display the personal workspace name without requiring a separate workspace-creation screen. Keep API and frontend origin/cookie settings consistent.

**Done when:** a user can register, verify, sign in and create/view a private draft through the UI.

## 11. Verify phase one

Use an isolated PostgreSQL test database, apply migrations, and test real authorization and constraints. At minimum verify:

- Registration creates exactly one personal tenant and OWNER membership; failed registration leaves no partial records.
- Anonymous and unverified users cannot manage forms.
- Tenant A cannot list/read/update/delete tenant B's forms or templates.
- Missing/forged tenant context fails closed; membership removal denies subsequent access.
- Submitted tenant/creator IDs cannot change ownership.
- Concurrent draft edits produce a revision conflict rather than lost changes.
- Refresh rotation/replay and logout work; responses/logs contain no credential material.
- Cross-tenant foreign keys reject inconsistent records.
- Migrations succeed against a clean database and the supported upgrade fixture.

Run the configured scripts, including shared-package builds before consumer tests:

```bash
pnpm build
pnpm lint
pnpm test
pnpm test:e2e
```

Add explicit typechecking and frontend end-to-end checks when their scripts exist. In CI, install from the root with `pnpm install --frozen-lockfile`, start an isolated database, migrate it, then run the checks. Record failures instead of claiming they passed.

**Phase one is complete when:** the UI-to-database draft journey works, tenant-isolation tests pass, and a clean checkout can reproduce setup from documented commands.

## 12. Continue with the form product

Next implement schema editing/preview, publish snapshots, public rendering, anonymous submissions, response management and CSV export using the current PRD's detailed contracts, adapted for tenancy. Public requests resolve the tenant from the published form, never from a client-supplied tenant ID. Publishing and submissions must preserve snapshot/version consistency.

Keep Redis, queues, webhooks, API keys and team invitations deferred until their feature requires them. Before deployment, document migrations, backup/restore, secrets, HTTPS, readiness checks and tenant-isolation verification.

## References

- Existing project specification: `../target.md` (currently conflicts with this guide's tenancy proposal).
- Existing backend walkthrough: `README.md` and numbered guides in this directory.
- [pnpm workspace documentation](https://github.com/pnpm/pnpm.io/blob/main/docs/workspaces.md): workspace layout and local dependency protocol.
- [NestJS database documentation](https://docs.nestjs.com/techniques/database): database integration and repository injection; check against installed package versions.

This file is a setup and implementation guide. Creating it does not restructure the repository, apply migrations or validate application tests.
