# AnswerValidatorService — step-by-step pseudocode

One section per function in `src/modules/submissions/answer-validator.service.ts`,
written as numbered steps. The file currently holds the signatures with
`NotImplementedException` bodies; these are the bodies.

Rules come from [16 — Schema & answer validation](./16-validation.md) part 2 and PRD §8.

**Functions**

| # | Function | Visibility |
|---|---|---|
| 1 | [`validate`](#1-validate) | public — the only entry point |
| 2 | [`validateField`](#2-validatefield) | private — dispatch |
| 3 | [`validateText`](#3-validatetext) | private — `text`, `textarea` |
| 4 | [`validateEmail`](#4-validateemail) | private — `email` |
| 5 | [`validateChoice`](#5-validatechoice) | private — `multiple_choice` |
| 6 | [`validateCheckbox`](#6-validatecheckbox) | private — `checkbox` |
| 7 | [`typeError`](#7-typeerror) | private — helper |

---

## 1. `validate`

```
IN   fields      list of FormField   from the PUBLISHED SNAPSHOT
     rawAnswers  unknown             untrusted, straight off the wire
OUT  { valid, answers, errors }
```

**Step 1 — Set up two accumulators.**
`errors` = empty list. `answers` = empty map.

**Step 2 — Reject a payload that is not a plain object.**
If `rawAnswers` is not an object, **or** is `null`, **or** is an array:
return immediately with `valid: false`, empty `answers`, and a single error
`(field: "answers", rule: "invalidType", message: "Answers must be an object.")`.
Do no further work — there is nothing to walk.

**Step 3 — Build the set of known field ids.**
`knownIds` = the `id` of every field in `fields`.

**Step 4 — Flag every submitted key that is not a known field.**
For each key in `rawAnswers`: if it is not in `knownIds`, append
`(field: key, rule: "unknownField")`.
> Append, do not drop. Silently ignoring an unknown key lets a respondent believe an
> answer was recorded when it never was.

**Step 5 — Walk `fields`, not the payload.**
This is the step order that matters: iterating the schema is what catches a *missing*
required answer. For each `field`:

- **5a.** Read `value` = `rawAnswers[field.id]`.
- **5b.** If `value` is `undefined` **or** `null`:
  - if `field.required` → append `(field.id, "required")`
  - either way, **continue** to the next field — an absent optional answer
    contributes nothing to `answers`
  > Absent and `null` are deliberately the same thing (PRD §8).
- **5c.** Otherwise call `validateField(field, value)`.
- **5d.** If it returned errors → append them all.
  Else if it returned a value → `answers[field.id] = value`.
  > Only a field that passed every check contributes to `answers`.

**Step 6 — Return everything collected.**
`valid` = (`errors` is empty). Return `{ valid, answers, errors }`.

> **Never short-circuit.** Collecting all errors lets the respondent fix the whole
> form in one pass instead of discovering six problems one submit at a time.

---

## 2. `validateField`

```
IN   field, value
OUT  { value?, errors }
```

**Step 1 — Switch on `field.type`** and delegate:

| `field.type` | call |
|---|---|
| `text`, `textarea` | `validateText` |
| `email` | `validateEmail` |
| `multiple_choice` | `validateChoice` |
| `checkbox` | `validateCheckbox` |

**Step 2 — Default branch: fail loudly.**
Any other type returns `(field.id, "unsupportedType")`.
> File upload and the rest are deferred (PRD §2). A silent fall-through would mark an
> unhandled type valid.

---

## 3. `validateText`

Handles `text` and `textarea`.

**Step 1 — Type check.**
If `value` is not a string, return `[typeError(field, "text")]` and stop.
> A number that would coerce cleanly is still the wrong JSON type (PRD §8).

**Step 2 — Trim.** `trimmed` = `value` with leading/trailing whitespace removed.

**Step 3 — Required + empty after trim → fail.**
If `field.required` and `trimmed` is empty, return `(field.id, "required")` and stop.
> PRD §8 names whitespace-only required strings specifically.

**Step 4 — Optional + empty after trim → absent.**
If `trimmed` is empty, return no value and no errors. The field simply is not in
`answers`.

**Step 5 — Hard ceiling.**
If `length(trimmed)` > `FORM_LIMITS.MAX_ANSWER_LENGTH` (10,000), return
`(field.id, "maxLength")` and stop.
> Applies regardless of what the field's own `maxLength` says — it is a storage limit,
> not a form setting.

**Step 6 — The field's own bounds.** Read `min` = `field.validation.minLength`,
`max` = `field.validation.maxLength`. These accumulate rather than returning early:

- if `min` is set and `length(trimmed) < min` → append `(field.id, "minLength")`
- if `max` is set and `length(trimmed) > max` → append `(field.id, "maxLength")`

**Step 7 — Return the trimmed value** alongside whatever errors accumulated.
> Store what was validated, not the original — otherwise an untrimmed string reaches
> the database having never been length-checked in that form.

---

## 4. `validateEmail`

**Step 1 — Type check.** Not a string → return `[typeError(field, "text")]`.

**Step 2 — Trim.**

**Step 3 — Empty after trim.**
If `field.required` → return `(field.id, "required")`.
Otherwise → return no value, no errors (absent).

**Step 4 — Length.**
`max` = `field.validation.maxLength`, defaulting to **320**.
If `length(trimmed) > max` → return `(field.id, "maxLength")` and stop.

**Step 5 — Pattern.**
If `trimmed` does not match `EMAIL_PATTERN` → return `(field.id, "isEmail")`.
> Conservative by design. The only real proof of a working address is a delivered
> message, so the pattern rejects obvious nonsense and nothing more.

**Step 6 — Return `trimmed` as-is.**
> **Do not lowercase.** PRD §4's normalisation is about `users.normalized_email`, an
> account identity. This is a respondent's answer; store it as given.

---

## 5. `validateChoice`

Handles `multiple_choice`. The answer is one option **id**, never a label.

**Step 1 — Type check.**
Not a string → return `[typeError(field, "a single option ID")]`.

**Step 2 — Resolve against the snapshot's options.**
Look for an option in `field.options` whose `id` equals `value`.

**Step 3 — No match → `(field.id, "unknownOption")`.**

**Step 4 — Match → return `value` unchanged.**

> Steps 2–3 are the payoff of the whole snapshot design: `field.options` comes from the
> snapshot the respondent's page was rendered from, so an option you deleted after
> publication is still accepted from a page loaded before the change.

---

## 6. `validateCheckbox`

The answer is a list of option ids. This function accumulates — it does not return on
the first problem.

**Step 1 — Type check, twice.**
If `value` is not an array → `[typeError(field, "an array of option IDs")]`.
If any element is not a string → the same error.
Either case returns immediately; there is nothing to inspect.

**Step 2 — Duplicates.**
If the count of distinct entries differs from the total count, append
`(field.id, "duplicateOption")`.
> An error, **not** a silent dedupe. A client sending the same option twice has a bug
> the respondent should hear about.

**Step 3 — Unknown ids.**
Build `validIds` from `field.options`. Walk the selection; on the first id not in
`validIds`, append `(field.id, "unknownOption")` and **stop walking**.
> One message is enough. Six copies of the same sentence is noise.

**Step 4 — Required.**
If `field.required` and the selection is empty, append `(field.id, "required")`.

**Step 5 — Selection bounds.**
`min` = `field.validation.minSelections`, `max` = `field.validation.maxSelections`.

- if `min` is set **and the selection is non-empty** and `count < min` → append
  `(field.id, "minSelections")`
  > The non-empty guard matters: an empty selection is already covered by step 4, and
  > without it a required-but-empty field reports two errors for one mistake.
- if `max` is set and `count > max` → append `(field.id, "maxSelections")`

**Step 6 — Return.**
If any errors accumulated, return them with no value. Otherwise return the selection.

---

## 7. `typeError`

```
IN   field, expected   a phrase like "text" or "an array of option IDs"
OUT  one FieldError
```

**Step 1 —** Return `(field: field.id, rule: "invalidType", message: "\"<field.label>\" must be <expected>.")`.

> Names what was *expected*, never what was *sent*. These messages reach logs and HTTP
> responses, and on an email field the submitted value is personal data (PRD §14).

---

## Error catalogue

Every `rule` the service can emit. The frontend matches on these, so they are a contract.

| `rule` | Raised by | When |
|---|---|---|
| `invalidType` | 1, 3–7 | Payload is not an object, or an answer is the wrong JSON type |
| `unknownField` | 1 | A submitted key matches no field in the snapshot |
| `required` | 1, 3, 4, 6 | Absent, null, whitespace-only, or an empty selection |
| `minLength` / `maxLength` | 3, 4 | Outside the field's bounds, or past the 10,000 ceiling |
| `isEmail` | 4 | Fails `EMAIL_PATTERN` |
| `unknownOption` | 5, 6 | Option id not in the snapshot's options |
| `duplicateOption` | 6 | The same option appears twice |
| `minSelections` / `maxSelections` | 6 | Selection count outside bounds |
| `unsupportedType` | 2 | A field type the validator does not handle |

---

## Invariants

Worth checking in review, not only in tests.

1. **Snapshot, never draft.** `fields` comes from the published snapshot the respondent's
   page was rendered from. Reading `form.draftSchema` instead reintroduces the exact bug
   snapshots exist to prevent.
2. **No submitted value appears in any message.** Grep the implementation for
   interpolation of `value` — there should be none.
3. **No I/O.** No repository, no DataSource, nothing awaited externally.
4. **Trimming is the only transformation.** No deduping, no lowercasing, no coercion.
5. **Everything in `answers` passed every check for its field.**
6. Publication state, honeypot, idempotency and rate limiting are **not** handled here —
   they belong to the submit transaction in `SubmissionsService`.

---

## Test checklist

Doc 16 prescribes 15 cases. At minimum:

- [ ] Non-object, null and array payloads each rejected with one `invalidType` (step 1.2)
- [ ] Unknown submitted key produces `unknownField` (step 1.4)
- [ ] Required: absent, `null`, `""` and `"   "` all produce `required`
- [ ] Optional: absent, `null` and `"   "` all store nothing and raise nothing
- [ ] Each of the five types rejects a wrong JSON type
- [ ] Text is stored **trimmed** (step 3.7)
- [ ] 10,001 characters rejected even when the field sets no `maxLength` (step 3.5)
- [ ] `minLength` / `maxLength` boundaries, inclusive
- [ ] Email: valid passes, `a@b` fails, **casing preserved** (step 4.6)
- [ ] `multiple_choice`: unknown option rejected, valid option stored
- [ ] `checkbox`: duplicate rejected rather than deduped (step 6.2)
- [ ] `checkbox`: one `unknownOption` for several bad ids (step 6.3)
- [ ] `checkbox`: required-but-empty yields `required` only, not also `minSelections` (step 6.5)
- [ ] Unknown field type produces `unsupportedType` (step 2.2)
- [ ] Several bad fields produce several errors in one call
- [ ] No message contains a submitted value

---

## Before you build

- `FieldError` comes from `src/common/interfaces/field-error.interface.ts`. Doc 16 imports
  it from `common/errors/error-codes.ts`, which **does not exist** in this repo.
  `FORM_LIMITS` and the field types are already in the forms module.
- `ApiExceptionFilter` currently flattens structured errors into a joined string, so these
  per-field errors are **lost on the way out** until that is fixed — see the closing
  section of [`submissions-api.md`](./submissions-api.md).
- The spec file will not run until the Jest/ESM config is fixed; see
  [`PENDING.md`](./PENDING.md) §5.

Related: [16 — Validation](./16-validation.md) · [17 — Submissions](./17-submissions.md) ·
[20 — Architecture map](./20-architecture-map.md) (validation layer 5) ·
[PENDING.md](./PENDING.md)
