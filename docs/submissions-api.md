# Submissions API — route definitions

Six routes. Two public, four owner-scoped.

| Method | Path | Auth | Success |
|---|---|---|---|
| GET | `/public/forms/:slug` | public | 200 |
| POST | `/public/forms/:slug/submissions` | public | 201 |
| GET | `/forms/:formId/submissions` | owner | 200 |
| GET | `/forms/:formId/submissions/export` | owner | 200 (CSV stream) |
| GET | `/forms/:formId/submissions/:submissionId` | owner | 200 |
| DELETE | `/forms/:formId/submissions/:submissionId` | owner | 204 |

## Conventions that apply to all six

- **Envelope.** Every JSON response is `{ success, message, meta, data }`. 204 returns no body. The CSV stream bypasses the envelope (`StreamableFile`).
- **Auth.** `JwtAuthGuard` is global; the two public routes carry `@Public()`. Owner routes additionally require a verified email once `VerifiedEmailGuard` exists.
- **Ownership is in the query predicate, never a prior lookup.** Every owner route resolves the parent form with `WHERE id = :formId AND createdBy = :userId`, and nested reads verify `(formId, submissionId)` together. Another user's form or a mismatched parent/child pair returns **404, never 403**.
- **Route order.** `export` must be registered **before** `:submissionId`, or Nest matches `export` as a submission ID.
- **Param pipes.** `:formId` and `:submissionId` use `ParseUUIDPipe` → 400 on a malformed UUID. `:slug` is a plain string.
- **Never logged:** answer bodies, `Idempotency-Key` values, tokens.

---

## 1. `GET /public/forms/:slug` — public

Returns the published snapshot an anonymous visitor is allowed to see. *(Implemented.)*

**Response `data` — `PublicFormDto`**

```ts
{
  slug: string;
  publicationVersion: number;
  title: string;
  description: string | null;
  fields: FormField[];      // from publishedSnapshot, never draftSchema
  submitText: string;
  successMessage: string;
}
```

**Rules**

- Serve from `publishedSnapshot` only. Never expose `draftSchema`, `createdBy`, owner email, counts, or any response data.
- **404 `"Form not found"`** — one generic message for unknown slug, `status = draft`, never published, and soft-deleted. The response must not let a caller distinguish these cases.
- Cache-safe for anonymous callers; no `Authorization` is read even if sent.

---

## 2. `POST /public/forms/:slug/submissions` — public

Accepts one anonymous submission, validated against the **current** published snapshot.

**Headers**

| Header | Required | Notes |
|---|---|---|
| `Idempotency-Key` | optional | Opaque client string. Scoped to the form, retained 24h. |

**Body — `CreateSubmissionDto`**

```ts
{
  publicationVersion: number;              // @IsInt @Min(1)
  answers: Record<string, string | string[]>;
  honeypot?: string;                       // @IsOptional @IsString
}
```

`answers` is validated by a schema-driven service, not by decorators. Validating only that it is an object is insufficient.

**Flow, in order**

1. Load the form by slug. Not found / unpublished / deleted → **404** generic.
2. **Honeypot:** if `honeypot` is a non-empty string, return a normal-looking **201** with a synthetic response and store nothing. No logging that marks the caller.
3. **Version check:** `publicationVersion !== form.publicationVersion` → **409** with code `FORM_CHANGED`. The client preserves the respondent's input and prompts a reload.
4. **Validate answers** against the snapshot (rules below) → **422** on failure.
5. Inside a transaction with a **pessimistic row lock on the form** (so publish / unpublish / delete cannot race acceptance): re-assert the form is still published, insert the submission with `answers`, a copy of `schemaSnapshot`, and `publicationVersion`.
6. Persist the idempotency record in the same transaction when a key was supplied.

**Answer validation rules**

- Unknown field ID in `answers` → invalid.
- Wrong JSON type for the field's type → invalid (string expected for `text`/`textarea`/`email`/`multiple_choice`; array of strings for `checkbox`).
- Required + missing, required + `null`, or required + whitespace-only string → invalid.
- Optional + absent → valid, key omitted from the stored answers. Optional + explicit `null` → invalid; absence is the only way to say "unanswered".
- `email` → must be a valid address; `maxLength` applies.
- `text` / `textarea` → `minLength` / `maxLength`; hard cap 10,000 characters.
- `multiple_choice` → must be exactly one option ID defined in the snapshot.
- `checkbox` → every element must be a defined option ID, no duplicates; `minSelections` / `maxSelections` apply.
- Request body over 256 KiB → **413**.

**Idempotency**

Table `submission_idempotency`: `(form_id, key_hash)` unique, plus `payload_hash`, `submission_id`, `expires_at`.

| Case | Result |
|---|---|
| New key | Process normally; store `key_hash`, `payload_hash`, `submission_id`, `expires_at = now + 24h` |
| Same key, same payload hash | Return the **original** 201 body again. Do not insert a second submission. |
| Same key, different payload | **409** — the key is already bound to different answers |
| Key for a form that is now unpublished or deleted | **404**, even though the key exists. Retries never resurrect access. |

Use a form-qualified foreign key to `submissions` so a record cannot point at another form's submission.

**Rate limiting**

10 submissions / minute / IP / form, plus a configurable form-wide ceiling → **429**. Configure trusted reverse-proxy IP handling. A single API instance may use the in-memory limiter; shared limiting is required before horizontal scaling. CORS is not spam protection.

**Response `data`** (201)

```ts
{ id: string; submittedAt: string; successMessage: string }
```

Granting no read access of any kind to private data.

**Status codes:** 201 · 404 · 409 (`FORM_CHANGED` / idempotency conflict) · 413 · 422 · 429

---

## 3. `GET /forms/:formId/submissions` — owner

Paginated list of the owner's responses for one form.

**Query — `SubmissionQueryDto`**

| Param | Rule | Default |
|---|---|---|
| `page` | int ≥ 1 | 1 |
| `limit` | int 1–100 | 20 |
| `from` | ISO date, UTC, inclusive | — |
| `to` | ISO date, UTC, inclusive | — |
| `sort` | allowlist: `createdAt` | `createdAt` |
| `order` | `ASC` \| `DESC` | `DESC` |

`sort` and `order` are allowlists because they reach `ORDER BY`. Secondary sort is always `id DESC`. `from > to` → **400**.

**Response**

```jsonc
{
  "success": true,
  "message": "Request successful",
  "meta": { "page": 1, "limit": 20, "total": 41, "totalPages": 3 },
  "data": [ { "id": "…", "answers": {…}, "schemaSnapshot": {…}, "publicationVersion": 2, "createdAt": "…" } ]
}
```

Each item carries **its own** `schemaSnapshot` so the client can render historical labels without a second fetch. `total` is matching rows, not the page length.

Index `(form_id, created_at, id)` backs this query.

**Status codes:** 200 · 400 · 404 (form unknown or not owned)

---

## 4. `GET /forms/:formId/submissions/export` — owner

Streams the owner's responses as CSV. **Register this route before `:submissionId`.**

**Query:** `from`, `to` — same semantics as the list route. No pagination.

**Response headers**

```
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="<form-slug>-responses-<YYYY-MM-DD>.csv"
```

Returned as a `StreamableFile`, which the response interceptor passes through unwrapped.

**CSV rules**

- **Cap 10,000 rows.** Above it, return an actionable error telling the owner to narrow the date range — do not silently truncate.
- Columns: `Response ID`, `Submitted at (UTC)`, then the **union of stable field IDs across the snapshots in scope**, ordered by the latest snapshot with extinct fields appended.
- Headers use readable labels. Duplicate labels across snapshots are disambiguated with a short field-ID suffix.
- Option IDs are translated to labels **through each row's own snapshot**.
- A field absent from a row's snapshot renders as an empty cell.
- Checkbox answers join their resolved labels with `, `.
- Escape quotes, newlines, and the delimiter per RFC 4180.
- **Neutralize formula injection:** any cell beginning `=`, `+`, `-`, `@`, tab, or CR is prefixed with `'`.
- An empty result still emits the header row.
- Stream rows; never build the whole file in memory.

**Status codes:** 200 · 400 · 404 · 422 (over the 10,000 cap)

---

## 5. `GET /forms/:formId/submissions/:submissionId` — owner

One response, for the detail view.

**Response `data`**

```ts
{
  id: string;
  formId: string;
  answers: Record<string, string | string[]>;
  schemaSnapshot: PublishedSnapshot;   // what it was validated against
  publicationVersion: number;
  createdAt: string;
}
```

Verify `(formId, submissionId)` **together** and the ownership of the parent form. A real submission ID under the wrong form ID is **404**, not 200 — this is the mixed parent/child case the ownership tests must cover.

**Status codes:** 200 · 400 (bad UUID) · 404

---

## 6. `DELETE /forms/:formId/submissions/:submissionId` — owner

Deletes one response after the client confirms.

- `@HttpCode(204)` — empty body, no envelope.
- Ownership and the `(formId, submissionId)` pair go in the **delete predicate**, not a prior lookup.
- Deletion reduces the form's response count, which is defined as retained submissions.
- Remove any `submission_idempotency` row referencing it in the same transaction, so a stale key cannot replay a deleted response.
- Already deleted / not owned → **404**. Deleting is not idempotent-by-404 here; report it honestly.

**Status codes:** 204 · 400 · 404

---

## Cascade from form deletion

`DELETE /forms/:formId` removes the form, all its submissions, and all its idempotency records **in one transaction**. For this MVP that is a real delete of the children, not an orphaning.

## One thing to fix while building these

The current `ApiExceptionFilter` flattens a thrown `BadRequestException({ message: string[], errors: FieldError[] })` down to `meta.errors: string[]` — the structured `{ field, rule, message }` array never reaches the client. The 422 on route 2 is the one place field-level errors genuinely matter. Either preserve `details.errors` in the filter, or accept that the public renderer maps errors client-side and the server's `meta.errors` is advisory prose.
