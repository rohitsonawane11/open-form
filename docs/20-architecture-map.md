# 20 — Architecture map

**The map, not a build step.** Docs 00–19 each build one piece and assume the previous ones are
done. This document draws all of them at once: the tables, the foreign keys between them, and
the route a single form field travels from the builder, through publish, through an anonymous
submission, into storage, and out to CSV.

It breaks the house template deliberately — there is no code to write here and nothing to
verify. Every diagram node names the doc that builds it, so the map stays a front door rather
than a competing source of truth.

**This diagrams the target** (`target.md` PRD v4.0, as specified by docs 12/15/16/17), using the
doc's naming — `snake_case`, `forms.user_id`, `password_hash`. The code today differs in several
places; [§10 Gaps](#10--gaps--target-vs-code-today) lists exactly how.

### The one question this map answers first

> *Why is there a whole document (`16-validation.md`) sitting between "forms" and "submissions"?*

Because there are **two validation problems**, and they cannot share a tool:

| | Is this **form definition** sane? | Do these **answers** match *that form's* snapshot? |
|---|---|---|
| Shape | Fixed, known at compile time | Known only at runtime |
| Tool | `class-validator` DTOs, discriminated on `type` | A schema-driven service |
| Runs at | Authoring time (`PATCH /forms/:id`, publish) | Submit time (`POST /public/forms/:slug/submissions`) |
| Lives in | `forms/dto/fields/*`, `form-schema.validator.ts` | `submissions/answer-validator.service.ts` |

No decorator can express the second one. PRD §11: *"validating only that `answers` is an object
is insufficient."* That sentence is the entire reason doc 16 exists.

---

## Contents

| § | Diagram | Answers |
|---|---|---|
| [1](#1--the-data-model--all-7-tables) | ER diagram | What tables exist and how they join |
| [2](#2--the-three-copies-of-a-schema) | Flow + state | Why a form's fields are stored three times |
| [3](#3--validation--the-six-layers) | Layered flow | Which layer catches which mistake |
| [4](#4--the-submission-request-end-to-end) | Sequence | What happens on `POST …/submissions`, in order |
| [5](#5--concurrency--the-two-races) | Sequence ×2 | Why there is a row lock and a revision number |
| [6](#6--the-request-pipeline) | Flow | Guard → pipe → controller → filter → envelope |
| [7](#7--module--endpoint-map) | Flow | Public surface vs. owned surface |
| [8](#8--one-fields-whole-journey) | Worked example | All of the above, on one `multiple_choice` field |
| [9](#9--index--concept--doc) | Table | Where each concept is built |
| [10](#10--gaps--target-vs-code-today) | Table | What the code doesn't do yet |

---

## 1 — The data model: all 7 tables

Source of truth: [`12-entities.md`](./12-entities.md) §2–§8.

```mermaid
erDiagram
    users ||--o{ auth_identities : "provider links"
    users ||--o{ sessions : "refresh sessions"
    users ||--o{ auth_tokens : "verify / reset"
    users ||--o{ forms : "owns"
    forms ||--o{ submissions : "receives"
    forms ||--o{ submission_idempotency : "scopes keys"
    submissions ||--o| submission_idempotency : "composite FK (id, form_id)"

    users {
        uuid id PK
        varchar name "2-100"
        varchar normalized_email UK "trim+lowercase"
        varchar email "as typed"
        varchar password_hash "nullable, select:false"
        timestamptz email_verified_at "nullable"
        enum status "active | suspended"
        timestamptz created_at
        timestamptz updated_at
    }

    auth_identities {
        uuid id PK
        uuid user_id FK "CASCADE"
        enum provider "google"
        varchar provider_subject "UK with provider"
    }

    sessions {
        uuid id PK
        uuid user_id FK "CASCADE"
        varchar refresh_token_hash UK "select:false"
        uuid family_id "rotation chain"
        int rotation_count
        timestamptz rotated_at "nullable"
        timestamptz expires_at
        timestamptz revoked_at "nullable"
        varchar user_agent "nullable"
    }

    auth_tokens {
        uuid id PK
        uuid user_id FK "CASCADE"
        enum purpose "email_verification | password_reset"
        varchar token_hash UK "select:false"
        timestamptz expires_at
        timestamptz consumed_at "nullable, single-use"
    }

    forms {
        uuid id PK
        uuid user_id FK "CASCADE"
        varchar title "200"
        text description "nullable"
        varchar slug UK "opaque, 32"
        enum status "draft | published"
        jsonb draft_schema "FormSchema"
        jsonb draft_settings "FormSettings"
        int draft_revision "optimistic lock"
        jsonb published_snapshot "nullable, frozen"
        int publication_version "never reset"
        timestamptz published_at "nullable"
    }

    submissions {
        uuid id PK "UK (id, form_id)"
        uuid form_id FK "CASCADE"
        jsonb answers "field_id -> value"
        jsonb schema_snapshot "frozen copy"
        int publication_version
        timestamptz created_at "no updated_at"
    }

    submission_idempotency {
        uuid id PK
        uuid form_id FK "CASCADE"
        varchar key_hash "UK with form_id"
        varchar payload_hash
        uuid submission_id FK "nullable"
        timestamptz expires_at "24h"
        timestamptz created_at
    }
```

### The five edges worth staring at

**1. `submission_idempotency → submissions` is a composite, form-qualified FK.**
PRD §10 requires it, and TypeORM decorators cannot express it — [`12-entities.md:562`](./12-entities.md)
adds it by hand:

```sql
ALTER TABLE submissions
  ADD CONSTRAINT uq_submissions_id_form_id UNIQUE (id, form_id);

ALTER TABLE submission_idempotency
  ADD CONSTRAINT fk_submission_idempotency_submission
  FOREIGN KEY (submission_id, form_id) REFERENCES submissions (id, form_id)
  ON DELETE CASCADE;
```

Without it, form A's idempotency record could point at form B's submission — leaking a
submission ID across forms. The database now rejects that; an application-level check would be
a bug waiting to happen.

**2. `published_snapshot` and `schema_snapshot` duplicate field definitions on purpose.**
That duplication is the design, not an oversight. See [§2](#2--the-three-copies-of-a-schema).

**3. One cascade chain deletes everything.**

```mermaid
flowchart LR
    U["DELETE user"] --> F["forms"] --> S["submissions"] --> I["submission_idempotency"]
    U --> AI["auth_identities"]
    U --> SE["sessions"]
    U --> AT["auth_tokens"]
```

PRD §9: *"Form deletion removes all associated responses… transactionally."* The FKs do it, not
service code.

**4. Three columns are `select: false`.** `password_hash`, `refresh_token_hash`, `token_hash`.
A plain `find()` physically cannot return them; doc 13 must opt in with `.addSelect()` to verify
a login. It is the single most effective guard against leaking a hash through a response DTO.

**5. `submissions` does not extend `BaseEntity`.** No `updated_at`, no soft delete. Submissions
are immutable — the only lawful operations are insert and delete.

### The JSONB shapes

Four of the columns above are JSONB. Their inner structure lives in
`src/modules/forms/types/form-schema.types.ts`:

```mermaid
classDiagram
    class FormSchema {
        +number schemaVersion
        +FormField fields
    }
    class FormField {
        +string id
        +FieldType type
        +string label
        +string helpText
        +string placeholder
        +boolean required
        +FieldOption options
        +FieldValidation validation
    }
    class FieldOption {
        +string id
        +string label
    }
    class FieldValidation {
        +number minLength
        +number maxLength
        +number minSelections
        +number maxSelections
    }
    class FormSettings {
        +string submitText
        +string successMessage
    }
    class PublishedSnapshot {
        +number schemaVersion
        +string title
        +string description
        +FormField fields
        +string submitText
        +string successMessage
        +string publishedAt
    }
    class SubmissionSnapshot {
        +number schemaVersion
        +string title
        +FormField fields
    }
    class SubmissionAnswers {
        +string fieldId
        +string value
    }

    FormSchema "1" o-- "0..50" FormField
    FormField "1" o-- "0..50" FieldOption
    FormField "1" o-- "0..1" FieldValidation
    PublishedSnapshot "1" o-- "*" FormField
    SubmissionSnapshot "1" o-- "*" FormField
    SubmissionAnswers ..> FormField : keyed by id
```

Read the list fields as arrays and the rest as optional unless marked otherwise: `id`, `type`,
`label` and `required` are the only mandatory members of `FormField`. Two details carry weight:

- `FormField.id` must match `/^[A-Za-z0-9_-]{1,64}$/` — it becomes a JSONB object key and a CSV
  column header, so the pattern is deliberately restrictive.
- `SubmissionAnswers` is `Record<string, string | string[]>` — a `string` for text, email and
  `multiple_choice`, a `string[]` for `checkbox`.

> **`FieldOption.id` is what gets stored, never `label`.** This single decision is what makes
> renaming an option safe. [§8](#8--one-fields-whole-journey) shows it paying off.

Which column holds which shape:

| Table.column | Shape | Mutable? |
|---|---|---|
| `forms.draft_schema` | `FormSchema` | Yes — every autosave |
| `forms.draft_settings` | `FormSettings` | Yes |
| `forms.published_snapshot` | `PublishedSnapshot` | Only on publish |
| `submissions.schema_snapshot` | `SubmissionSnapshot` | **Never** |
| `submissions.answers` | `SubmissionAnswers` | **Never** |

Limits, enforced server-side (`src/modules/forms/form-limits.ts`, PRD §6):

| Constant | Value |
|---|---|
| `MAX_FIELDS` | 50 per form |
| `MAX_OPTIONS` | 50 per choice field |
| `MAX_LABEL_LENGTH` | 200 |
| `MAX_HELP_TEXT_LENGTH` | 1,000 |
| `MAX_ANSWER_LENGTH` | 10,000 |
| `MAX_SCHEMA_BYTES` | 262,144 (256 KiB) |
| `STABLE_ID_PATTERN` | `/^[A-Za-z0-9_-]{1,64}$/` |

---

## 2 — The three copies of a schema

The most confusing thing in the system, and the thing every other design decision hangs off:
**the same field definitions are stored three times, on purpose.**

```mermaid
flowchart LR
    subgraph builder["Authoring — doc 15"]
        D["forms.draft_schema<br/><b>mutable</b><br/>guarded by draft_revision"]
    end
    subgraph live["Publication — doc 15"]
        P["forms.published_snapshot<br/><b>frozen</b><br/>stamped publication_version"]
    end
    subgraph record["The response — doc 17"]
        S["submissions.schema_snapshot<br/><b>frozen forever</b><br/>one copy per response"]
    end

    D -->|"POST /forms/:id/publish<br/>copy + version++"| P
    P -->|"GET /public/forms/:slug<br/>render"| R(["Respondent's page"])
    R -->|"POST …/submissions<br/>validate against P, store copy"| S
    D -.->|"never read by<br/>the public side"| R

    style D fill:#fff4e6,stroke:#d9822b
    style P fill:#e6f3ff,stroke:#2b7cd9
    style S fill:#e9f7e9,stroke:#2d9a4e
```

| Copy | Who writes it | Who reads it | Why it exists |
|---|---|---|---|
| `draft_schema` | Owner, on every autosave | Owner, publish | The work in progress. Edits here must never affect a live form. |
| `published_snapshot` | Publish only | Public render, answer validation | What respondents actually see. Separating it is what makes "Publish Changes" mean something. |
| `schema_snapshot` | The submit transaction | CSV export, response detail | PRD §7: *"Each response stores the snapshot used to validate it, preserving old labels/options after republishing."* |

### Form lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft: POST /forms<br/>publication_version = 0<br/>published_snapshot = null

    draft --> draft: PATCH /forms/:id<br/>draft_revision++<br/>(409 if stale)

    draft --> published: POST /forms/:id/publish<br/>validateForPublication()<br/>snapshot := draft<br/>publication_version++<br/>published_at := now

    published --> published: republish<br/>snapshot := draft<br/>publication_version++<br/><i>old responses unaffected</i>

    published --> draft: POST /forms/:id/unpublish<br/>status := draft<br/>published_snapshot := null<br/><i>version NOT reset</i>

    published --> [*]: DELETE<br/>cascade removes submissions
    draft --> [*]: DELETE
```

Two rules this diagram encodes:

- **`publication_version` only ever increases.** Unpublishing does not reset it. A respondent
  holding a stale page after an unpublish/republish cycle still gets `409 FORM_CHANGED` rather
  than silently submitting against the wrong schema.
- **Editing the draft of a published form changes nothing public.** `draft_schema` and
  `published_snapshot` are different columns; nothing copies one to the other except publish.

---

## 3 — Validation: the six layers

```mermaid
flowchart TD
    REQ([HTTP request]) --> L1

    subgraph authoring["AUTHORING TIME — the shape is fixed and known at compile time"]
        L1["<b>1 · Transport</b><br/>ValidationPipe whitelist + forbidNonWhitelisted<br/>body size cap<br/><i>doc 07</i>"]
        L2["<b>2 · Schema DTOs</b><br/>FormSchemaDto discriminated on 'type'<br/>BaseFieldDto · TextFieldDto · ChoiceFieldDto<br/><i>doc 16 part 1</i>"]
        L3["<b>3 · Cross-field schema</b><br/>validateFormSchema()<br/><i>doc 15/16</i>"]
        L4["<b>4 · Publication gate</b><br/>validateForPublication()<br/><i>doc 15</i>"]
        L1 --> L2 --> L3 --> L4
    end

    subgraph submit["SUBMIT TIME — the shape is only known at runtime"]
        L5["<b>5 · Answer validator</b><br/>AnswerValidatorService.validate(fields, rawAnswers)<br/>fields come from the SNAPSHOT<br/><i>doc 16 part 2</i>"]
    end

    L6["<b>6 · Database</b><br/>unique · FK · composite FK · row lock<br/><i>doc 12</i>"]

    L1 -. "public submit path<br/>skips 2-4 entirely" .-> L5
    L4 --> L6
    L5 --> L6
    L6 --> OK([stored])

    L1 -->|fail| E400["400 — joined messages"]
    L2 -->|fail| E400
    L3 -->|fail| E400
    L4 -->|fail| E422["422 VALIDATION_FAILED<br/>+ FieldError[]"]
    L5 -->|fail| E422
    L6 -->|conflict| E409["409 — stale revision<br/>or FORM_CHANGED"]

    style submit fill:#fff4e6,stroke:#d9822b
    style L5 fill:#ffe9d6,stroke:#d9822b
```

**Read the dotted line.** A public submission enters at layer 1 and jumps straight to layer 5.
Layers 2–4 never run for it — they validate a *form definition*, and a respondent never sends
one. That is why layer 5 cannot be built out of decorators, and why it needs its own document.

| # | Layer | Where | Catches | Doc |
|---|---|---|---|---|
| 1 | Transport | global `ValidationPipe(VALIDATION_PIPE_OPTIONS)` | malformed JSON, unknown properties, oversized bodies | 07 |
| 2 | Schema DTOs | `forms/dto/fields/*`, `form-schema.dto.ts` | unknown field `type`, `schemaVersion !== 1`, bad ID pattern, label/help-text lengths, option counts | 16 |
| 3 | Cross-field schema | `validateFormSchema()` | duplicate field IDs, duplicate option IDs, blank option labels, `minLength > maxLength`, `maxSelections > optionCount`, >50 fields, >256 KiB | 15/16 |
| 4 | Publication gate | `validateForPublication()` | blank title, zero fields, choice field with no options | 15 |
| 5 | Answer validator | `AnswerValidatorService` | unknown field IDs, wrong JSON types, whitespace-only required strings, invalid email, invalid choice IDs, duplicate checkbox options, exceeded bounds | 16 |
| 6 | Database | constraints + `pessimistic_write` | races, cross-form references, slug collisions | 12 |

### Why layers 3 and 4 are separate

`validateFormSchema()` runs on every autosave; `validateForPublication()` only on publish. The
split exists so an **empty draft stays saveable**. "Add at least one field" is a publication
requirement, not a save requirement — enforcing it on `PATCH` would make a brand-new form
impossible to autosave.

`validateForPublication()` delegates to `validateFormSchema()` and appends its own errors, so
publishing is strictly stricter than saving.

### The error currency

Every layer from 3 down emits the same shape — `src/common/interfaces/field-error.interface.ts`:

```ts
interface FieldError { field: string; rule: string; message: string }
```

`field` is a path (`fields.fld_1.options`), `rule` is a machine token (`duplicateId`, `range`,
`maxSize`, `unknownField`, `required`), `message` is for humans. One currency means the frontend
has one renderer for authoring errors and submission errors alike.

> **Error messages never echo the submitted value.** `"That is not a valid choice"`, not
> `` `"${value}" is not valid` ``. Those strings reach logs and responses, and for an email
> field the value is personal data (PRD §14).

### The five field types × what gets checked

| Type | Answer shape | Checked at submit (layer 5) | Config checked at authoring (layers 2–4) |
|---|---|---|---|
| `text` | `string` | type, trim-nonempty if required, `minLength`/`maxLength`, ≤10,000 | lengths are integers, `min ≤ max` |
| `textarea` | `string` | same as `text` | same as `text` |
| `email` | `string` | type, trim-nonempty if required, `EMAIL_PATTERN`, `maxLength` | `maxLength` only |
| `multiple_choice` | `string` (an option **ID**) | type, ID exists in the snapshot's `options` | ≥1 option, unique option IDs, non-blank labels, ≤50 |
| `checkbox` | `string[]` (option **IDs**) | array type, every ID known, no duplicates, `minSelections`/`maxSelections` | ≥1 option, unique IDs, `min ≤ max`, `max ≤ optionCount` |

Absent vs. null vs. required, from PRD §8: *"Missing/null optional answers are absent; required
null is invalid."* So `undefined` and `null` behave identically — optional fields contribute
nothing to stored `answers`, required fields produce a `required` error.

The email pattern is deliberately conservative:

```ts
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
```

The goal is rejecting obvious nonsense, not adjudicating RFC 5322 — the only real proof of a
working address is a delivered message.

---

## 4 — The submission request, end to end

`POST /public/forms/:slug/submissions` — the endpoint everything else protects. The order of
these steps is load-bearing; this is [`17-submissions.md`](./17-submissions.md) §3 drawn out.

```mermaid
sequenceDiagram
    autonumber
    actor R as Respondent
    participant T as SubmissionThrottlerGuard<br/>(doc 11)
    participant P as ValidationPipe<br/>(doc 07)
    participant S as SubmissionsService<br/>(doc 17)
    participant DB as Postgres
    participant V as AnswerValidatorService<br/>(doc 16)

    R->>T: POST /public/forms/:slug/submissions<br/>Idempotency-Key? · body
    T-->>R: 429 RATE_LIMITED (per-IP)
    T->>P: pass
    P->>P: CreateSubmissionDto<br/>publicationVersion:int · answers:object · honeypot?:string
    P-->>R: 400 (malformed / unknown props)
    P->>S: submit(slug, dto, idempotencyKey)

    rect rgb(240, 245, 255)
    note over S,DB: ONE TRANSACTION
    S->>DB: SELECT … WHERE slug = :slug FOR UPDATE
    DB-->>S: form row (locked)

    note over S: publication state checked INSIDE the lock —<br/>check-then-lock leaves a window for an unpublish
    S-->>R: 404 (missing / draft / no snapshot)

    S->>S: honeypot filled?
    S-->>R: 201 fake receipt — <b>no row written</b>

    S->>S: form-wide abuse ceiling
    S-->>R: 429 RATE_LIMITED

    S->>DB: find idempotency by (form_id, key_hash)
    DB-->>S: record?
    S-->>R: 201 original receipt (same key + same payload)
    S-->>R: 409 (same key, changed payload)

    note over S: version checked AFTER idempotency, so a retry of an<br/>already-accepted submission survives a republish
    S->>S: dto.publicationVersion === form.publication_version?
    S-->>R: 409 FORM_CHANGED { currentVersion }

    S->>V: validate(published_snapshot.fields, dto.answers)
    V-->>S: { valid, answers, errors[] }
    S-->>R: 422 VALIDATION_FAILED + FieldError[]

    S->>DB: INSERT submissions<br/>answers · schema_snapshot · publication_version
    S->>DB: INSERT submission_idempotency (expires_at = now + 24h)
    DB-->>S: committed
    end

    S-->>R: 201 { id, submittedAt, message }
```

### Why each ordering decision is there

| Decision | If reversed |
|---|---|
| Lock the row, **then** check publication state | An unpublish commits between the check and the insert; a response lands on a form that is no longer public. |
| Honeypot returns a **generic success** | An error response tells the bot it was detected. Success teaches it nothing. |
| Idempotency **before** the version check | A client retrying an already-accepted submission gets `409 FORM_CHANGED` instead of its original receipt, just because someone republished in between. |
| Payload hash is over **sorted keys** | A re-serialized retry with different key ordering looks like a changed payload and 409s. |
| `schema_snapshot` written **with** the row | Renaming an option later silently rewrites the meaning of every past answer. |

### Outcomes

| Condition | Status | Code | Client sees |
|---|---|---|---|
| Valid | 201 | — | `{ id, submittedAt, message }` — a receipt, **not** read access |
| Honeypot filled | 201 | — | Identical-looking receipt; nothing stored |
| Slug unknown / draft / unpublished | 404 | `NOT_FOUND` | One message for all three — never reveals which |
| Per-IP or per-form ceiling | 429 | `RATE_LIMITED` | Generic retry message |
| Stale `publicationVersion` | 409 | `FORM_CHANGED` | Current version, so the client can reload |
| Same key, changed payload | 409 | `IDEMPOTENCY_CONFLICT` | — |
| Answers fail layer 5 | 422 | `VALIDATION_FAILED` | `FieldError[]` with `field` + `rule` |
| Body malformed / unknown props | 400 | — | Joined messages |

### What is never stored

PRD §9: *"Full respondent IP/user-agent storage is disabled by default."* The `submissions`
table has no IP and no user-agent column by design. The throttler hashes the IP into an
in-memory limiter key; it never reaches the database. Answers are redacted from logs by doc 04's
logger, and `Idempotency-Key` is in the redaction list too.

---

## 5 — Concurrency: the two races

### Race A — autosave vs. a second tab

```mermaid
sequenceDiagram
    participant T1 as Tab 1
    participant T2 as Tab 2
    participant DB as forms row<br/>draft_revision = 7

    T1->>DB: GET → draft_revision 7
    T2->>DB: GET → draft_revision 7
    T1->>DB: PATCH { expectedDraftRevision: 7, … }
    note over DB: UPDATE … WHERE draft_revision = 7<br/>SET draft_revision = draft_revision + 1
    DB-->>T1: 200 — now 8
    T2->>DB: PATCH { expectedDraftRevision: 7, … }
    note over DB: WHERE draft_revision = 7 → affected = 0
    DB-->>T2: 409 — reload, do not overwrite
```

The guard is the `WHERE` clause, not a read-then-write check. `affected === 0` is then
disambiguated by re-reading the row: not found / not yours → **404**; found with a different
revision → **409**. PRD §6: *"stale writes return 409 rather than overwrite edits from another
tab."*

### Race B — publish vs. an in-flight submission

```mermaid
sequenceDiagram
    actor R as Respondent
    participant Sub as SubmissionsService
    participant DB as forms row
    participant Own as Owner (publish)

    R->>Sub: POST …/submissions (publicationVersion = 3)
    Sub->>DB: SELECT … FOR UPDATE
    DB-->>Sub: locked (version 3)
    Own->>DB: SELECT … FOR UPDATE
    note over Own,DB: blocks — waits for the submission's transaction
    Sub->>Sub: validate against snapshot v3
    Sub->>DB: INSERT submission (publication_version = 3)
    Sub-->>R: 201
    note over DB: commit releases the lock
    DB-->>Own: locked (version 3)
    Own->>DB: snapshot := draft · version := 4
    Own-->>Own: 200
```

Both paths take the same `pessimistic_write` lock, so they serialize: whichever arrives first
completes, and the second sees committed state. The next respondent to submit with
`publicationVersion: 3` gets `409 FORM_CHANGED` — but *this* respondent, who loaded the page
before the republish, was validated against what they actually saw.

---

## 6 — The request pipeline

```mermaid
flowchart LR
    REQ([Request]) --> MW["pino-http middleware<br/>requestId · redaction<br/><i>docs 04, 05</i>"]
    MW --> G1["JwtAuthGuard (APP_GUARD)<br/>skips when @Public()<br/><i>doc 13</i>"]
    G1 --> G2["VerifiedEmailGuard<br/>owner routes only<br/><i>doc 13</i>"]
    G2 --> G3["Throttlers<br/><i>doc 11</i>"]
    G3 --> PIPE["ValidationPipe<br/>whitelist · transform<br/><i>doc 07</i>"]
    PIPE --> CTRL["Controller<br/>@CurrentUser · UuidParam"]
    CTRL --> SVC["Service<br/>layers 3-5 + transactions"]
    SVC --> REPO[("TypeORM / Postgres")]

    REPO --> INT["ResponseInterceptor<br/>{success, message, meta, data}"]
    INT --> RES([200 / 201 / 204])

    SVC -. throw .-> FILT["ApiExceptionFilter<br/>{success:false, message, meta, data:null}"]
    PIPE -. throw .-> FILT
    G1 -. throw .-> FILT
    FILT --> ERR([4xx / 5xx])

    style FILT fill:#ffe9e9,stroke:#d94b4b
    style INT fill:#e9f7e9,stroke:#2d9a4e
```

Both exits produce the one envelope described in [`api-responses.md`](./api-responses.md) and
[`06-exceptions.md`](./06-exceptions.md). Registration lives in
`src/common/api-response.module.ts` (`APP_INTERCEPTOR` + `APP_FILTER`); `JwtAuthGuard` is bound
as `APP_GUARD` by `AuthModule`, which is why `@Public()` is opt-*out*, not opt-in.

---

## 7 — Module & endpoint map

```mermaid
flowchart TB
    subgraph pub["PUBLIC — no auth, @Public()"]
        P1["GET /public/forms/:slug"]
        P2["POST /public/forms/:slug/submissions"]
    end

    subgraph own["OWNED — JWT + verified email + ownership-in-the-predicate"]
        O1["POST /forms"]
        O2["GET /forms"]
        O3["GET · PATCH · DELETE /forms/:formId"]
        O4["POST /forms/:formId/publish · unpublish"]
        O5["GET /forms/:formId/submissions"]
        O6["GET /forms/:formId/submissions/export"]
        O7["GET · DELETE /forms/:formId/submissions/:submissionId"]
    end

    FM["FormsModule<br/>doc 15"]
    SM["SubmissionsModule<br/>doc 17"]
    AM["AuthModule<br/>doc 13"]
    UM["UsersModule<br/>doc 14"]
    CM["common/<br/>docs 06, 10, 11"]
    AV["AnswerValidatorService<br/>doc 16"]

    P1 --> SM
    P2 --> SM
    O1 & O2 & O3 & O4 --> FM
    O5 & O6 & O7 --> SM

    SM --> AV
    SM --> FM
    FM --> AM
    AM --> UM
    FM --> CM
    SM --> CM

    style pub fill:#fff4e6,stroke:#d9822b
    style own fill:#e6f3ff,stroke:#2b7cd9
```

Two rules this map encodes:

- **404, never 403.** Ownership is a predicate in the query (`WHERE id = :id AND user_id = :me`),
  not a check after the fetch. Another user's form is indistinguishable from a non-existent one.
  The same rule extends to nested routes: `/forms/:formId/submissions/:submissionId` must verify
  the submission belongs to *that* form, owned by *that* user.
- **`export` is registered before `:submissionId`.** Express matches in declaration order; a
  later static route is unreachable. Otherwise `export` is captured as a `submissionId`, fails
  UUID validation, and the endpoint 400s forever with no obvious cause (PRD §12).

---

## 8 — One field's whole journey

Everything above, on a single `multiple_choice` field. Follow `fld_color` from the builder to
the CSV.

```mermaid
flowchart LR
    A["<b>1 · Builder</b><br/>owner adds a question<br/>PATCH /forms/:id"] --> B
    B["<b>2 · draft_schema</b><br/>jsonb, draft_revision++"] --> C
    C["<b>3 · Publish</b><br/>validateForPublication()<br/>published_snapshot := draft<br/>publication_version = 1"] --> D
    D["<b>4 · Public render</b><br/>GET /public/forms/:slug<br/>labels from the snapshot"] --> E
    E["<b>5 · Respondent picks</b><br/>sends opt_b, not the label"] --> F
    F["<b>6 · Layer 5</b><br/>is opt_b in snapshot.options?"] --> G
    G["<b>7 · Stored</b><br/>answers + schema_snapshot<br/>in one transaction"] --> H
    H["<b>8 · CSV export</b><br/>header + label from<br/>the row's OWN snapshot"]

    style C fill:#e6f3ff,stroke:#2b7cd9
    style F fill:#ffe9d6,stroke:#d9822b
    style G fill:#e9f7e9,stroke:#2d9a4e
```

**1–2. The owner adds the question.** `PATCH /forms/:formId` carries the whole schema plus
`expectedDraftRevision`. Layers 1–3 run: the DTO discriminator picks `MultipleChoiceFieldDto`
because `type` is `multiple_choice`, then `validateFormSchema()` checks for duplicate option
IDs and size limits. Stored in `forms.draft_schema`:

```json
{
  "schemaVersion": 1,
  "fields": [{
    "id": "fld_color",
    "type": "multiple_choice",
    "label": "Favourite colour",
    "required": true,
    "options": [
      { "id": "opt_a", "label": "Red" },
      { "id": "opt_b", "label": "Blue" }
    ]
  }]
}
```

**3. Publish.** Layer 4 runs — title non-blank, at least one field, choice field has options.
The draft is copied into `forms.published_snapshot`, `publication_version` becomes `1`,
`published_at` is stamped. `draft_schema` is untouched and stays editable.

**4. The public page.** `GET /public/forms/:slug` returns `PublicFormDto` built from the
snapshot — never from the draft — along with `publicationVersion: 1`, which the page keeps so it
can send it back.

**5–6. Submit.** The respondent picks "Blue". The page sends the **option ID**:

```json
{ "publicationVersion": 1, "answers": { "fld_color": "opt_b" } }
```

Layer 5 resolves `opt_b` against `published_snapshot.fields[0].options`. An ID not in that list
is `{ field: "fld_color", rule: "invalidChoice" }` → 422. A key that isn't `fld_color` at all is
`{ rule: "unknownField" }` → 422, because silently dropping it would let the respondent believe
an answer was recorded when it was not.

**7. Stored.** One row, one transaction:

```json
{
  "answers": { "fld_color": "opt_b" },
  "schema_snapshot": {
    "schemaVersion": 1,
    "title": "Colour survey",
    "fields": [{ "id": "fld_color", "label": "Favourite colour",
                 "options": [{ "id": "opt_a", "label": "Red" },
                             { "id": "opt_b", "label": "Blue" }] }]
  },
  "publication_version": 1
}
```

### The payoff

Now the owner renames `opt_b` from **"Blue"** to **"Navy"** and republishes
(`publication_version` → 2). A new response comes in.

| | Response #1 (v1) | Response #2 (v2) |
|---|---|---|
| `answers.fld_color` | `"opt_b"` | `"opt_b"` |
| `schema_snapshot` label for `opt_b` | **"Blue"** | **"Navy"** |
| CSV cell | `Blue` | `Navy` |

Both rows store the same opaque ID; each renders through **its own** snapshot. The first
respondent chose "Blue" and the export still says so.

```mermaid
flowchart LR
    subgraph before["Without schema_snapshot"]
        X1["answers: opt_b"] --> X2["render via<br/>CURRENT snapshot"] --> X3["CSV: 'Navy'<br/>❌ they never saw that word"]
    end
    subgraph after["With schema_snapshot — the design"]
        Y1["answers: opt_b"] --> Y2["render via<br/>THIS ROW's snapshot"] --> Y3["CSV: 'Blue'<br/>✅ what they actually chose"]
    end
    style X3 fill:#ffe9e9,stroke:#d94b4b
    style Y3 fill:#e9f7e9,stroke:#2d9a4e
```

That is the whole reason `submissions.schema_snapshot` duplicates data. It is not denormalisation
for speed — it is the only way the historical record stays true.

**8. CSV export.** `GET /forms/:formId/submissions/export` streams rows, each resolving its IDs
through its own snapshot, with leading `=`, `+`, `-`, `@` neutralised against spreadsheet
formula injection (doc 17 §5).

---

## 9 — Index: concept → doc

| Concept | Built in |
|---|---|
| Postgres, DataSource, migrations, snake_case | [03](./03-database.md) |
| Structured logs, answer/token redaction | [04](./04-logger.md), [05](./05-request-context.md) |
| The `{success, message, meta, data}` envelope, `FieldError` | [06](./06-exceptions.md), [api-responses](./api-responses.md) |
| Global `ValidationPipe`, `/api/v1`, helmet, CORS | [07](./07-bootstrap.md) |
| `@CurrentUser()`, `@Public()`, pagination | [10](./10-common.md) |
| Throttlers, per-form abuse ceiling, honeypot | [11](./11-rate-limiting.md) |
| All 7 tables, indexes, the composite FK | [12](./12-entities.md) |
| JWT, refresh rotation, replay detection, Google | [13](./13-auth.md) |
| `/users/me`, transactional mail | [14](./14-users-mail.md) |
| Form CRUD, ownership, publish/unpublish, `FORM_LIMITS` | [15](./15-forms.md) |
| Field DTOs, the `type` discriminator, `AnswerValidatorService` | [16](./16-validation.md) |
| Public read, submit transaction, idempotency, CSV | [17](./17-submissions.md) |
| Ownership matrix, race tests, log-hygiene tests | [18](./18-testing.md) |

---

## 10 — Gaps: target vs. code today

Everything above describes the target. Here is where `src/` currently differs — each row names
the file and the doc that closes it.

### Structural

| Gap | Where | Doc |
|---|---|---|
| **The entire submission side is missing.** `Submission` is `export class Submission {}` with no `@Entity`; `CreateSubmissionDto` is `{}`; `SubmissionsService` returns scaffold strings; `SubmissionsController` is untouched `nest g resource` output on `@Controller('submissions')`, not the PRD route shape — and is accidentally JWT-guarded since nothing is `@Public()`. | `src/modules/submissions/**` | 12, 17 |
| **`AnswerValidatorService` does not exist.** Layer 5 of §3 is unbuilt. This is precisely doc 16's "If you skip this": the public write endpoint would accept arbitrary JSONB from anonymous users. | — | 16 |
| **Only 2 of 7 tables exist.** `users` and `forms`. `auth_identities`, `sessions`, `auth_tokens`, `submissions`, `submission_idempotency` are absent, so §1's ER diagram is currently one edge. | — | 12 |
| **No migrations.** `synchronize: !isProduction`; no `data-source.ts`, no `snake-naming.strategy.ts`. Columns are therefore camelCase (`createdAt`, `createdBy`), not the `snake_case` §1 shows. | `src/database/database.module.ts` | 03 |
| **`main.ts` is minimal.** No `setGlobalPrefix('api/v1')`, helmet, CORS, Swagger, or shutdown hooks — routes serve at `/forms`, not `/api/v1/forms`. | `src/main.ts` | 07, 09 |

### Naming drift (why §1 may not match your database)

| §1 / doc 12 | Code today |
|---|---|
| `forms.user_id` | `forms.createdBy` (+ untyped `updatedBy` / `deletedBy` varchar columns with no FK, not in doc 12 at all) |
| `users.name` | `users.firstName` + `users.lastName` |
| `users.password_hash` | `users.password` |
| `users.email_verified_at`, `users.status` | missing |
| `idx_forms_user_id_updated_at_id` | `idx_forms_created_by_updated_at_id` |

### Correctness

| Gap | Where |
|---|---|
| **`ApiExceptionFilter` discards structured errors.** It reads `details.message` only, so the `errors: FieldError[]` that `FormsService` attaches is dropped — clients get joined strings in `meta.errors`, never `field` or `rule`. This breaks PRD §12's field-level errors today, and would silently defeat layer 5's entire output once the answer validator lands. | `src/common/filters/api-exception.filter.ts` |
| **`unpublish` throws `NotImplementedException`** — the `published → draft` transition in §2 is undrawn in code. | `src/modules/forms/forms.service.ts:263` |
| **`handleUniqueConstraintError` is never called from `FormsService`**, so a `uq_forms_slug` collision surfaces as a raw `QueryFailedError` → 500 instead of a 409. | `src/common/helpers/database-error.helper.ts` |
| **Stray `console.log`** bypassing the structured logger. | `api-exception.filter.ts`, `database-error.helper.ts` |
| **`validateForPublication()` has no tests** — `form-schema.validator.spec.ts` covers only `validateFormSchema()`. | `src/modules/forms/form-schema.validator.spec.ts` |
| **`api-keys` and `templates` modules** are leftover scaffolding; they are not among `target.md` §10's seven tables and are not imported by `AppModule`. | `src/modules/api-keys`, `src/modules/templates` |

---

Back to the [index](./README.md) · the validation story starts at [16 — Schema & answer validation](./16-validation.md)
