# OpenForms — Frontend Build Specification

**Audience:** the coding agent building the OpenForms web client.
**Status:** authoritative. This document is self-contained — you do not need access to the backend repository to build from it.
**Backend:** NestJS + PostgreSQL, partially implemented. §4 marks exactly which endpoints are live and which you must mock.

Read this document end to end before writing code. Where it states an exact value — a token, a limit, an error message, a payload shape — use that value verbatim. Where it leaves something open, it says so explicitly.

---

## 1. Product brief

OpenForms is a personal form builder. One person signs up, builds a form in a visual editor, publishes it to a public link, and collects anonymous responses they can review and export.

**The core journey, which is the thing that must work:**

```
register → verify email → create form → publish → share link
         → receive submission → review responses → export CSV
```

**Two actors, and only two:**

| Actor | Can do |
|---|---|
| Authenticated form owner | Manage *their own* forms, view and delete *their own* responses, export CSV |
| Anonymous respondent | Open a published form at `/f/:slug` and submit answers. No account, ever. |

There are no teams, organisations, tenants, workspaces, roles, permissions, invitations, or sharing-with-collaborators. Ownership is a single user ID on the form. Do not build any UI that implies otherwise.

**Explicitly out of scope — do not build, do not stub, do not leave "coming soon" affordances for:**

conditional logic · multi-page / branching forms · file upload fields · form duplication · templates · webhooks · submission notification emails · payments · AI form generation · custom domains · advanced analytics or charts · scheduled closing · response limits · redirect-after-submit · account deletion · email-address change · session management UI · audit logs.

If a design instinct pulls you toward one of these, resist it. The MVP is small on purpose; its quality bar is high on purpose.

**Five field types, and only five:** `text`, `textarea`, `email`, `multiple_choice`, `checkbox`.

---

## 2. Stack and scaffolding

The stack is fixed. Do not substitute.

| Concern | Choice |
|---|---|
| Framework | Next.js (App Router), TypeScript strict |
| Styling | Tailwind CSS |
| Components | shadcn/ui |
| Icons | lucide-react |
| Server state | TanStack Query v5 |
| HTTP | Axios |
| Forms | React Hook Form + Zod (`@hookform/resolvers`) |
| Drag and drop | dnd-kit (`@dnd-kit/core`, `@dnd-kit/sortable`) |
| Dates | date-fns |
| API mocking | MSW (Mock Service Worker) |
| Package manager | pnpm |

Local client state: React state and context. Reach for Zustand **only** for builder selection state (`selectedFieldId`) if prop drilling becomes genuinely painful. Server data lives in TanStack Query and nowhere else — never mirror a query result into a store.

### Scaffold

```bash
pnpm create next-app@latest openforms-web --typescript --tailwind --eslint --app --src-dir --use-pnpm
cd openforms-web
pnpm dlx shadcn@latest init
pnpm add @tanstack/react-query axios react-hook-form zod @hookform/resolvers \
         @dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities date-fns lucide-react
pnpm add -D msw @axe-core/react
```

shadcn components to install up front:

```bash
pnpm dlx shadcn@latest add button input textarea label checkbox radio-group select \
  card dialog alert-dialog dropdown-menu sheet drawer tabs badge separator skeleton \
  sonner tooltip popover switch table form scroll-area alert
```

### Ports — read this

The backend currently listens on **port 3000**, which is also Next.js's default. Run the web app on **3100**:

```jsonc
// package.json
"scripts": { "dev": "next dev -p 3100", "build": "next build", "start": "next start -p 3100" }
```

### Environment

```bash
# .env.local
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000
NEXT_PUBLIC_USE_MOCKS=true      # MSW intercepts the not-yet-built endpoints (§4.6)
```

Every product route is under `/api/v1`. The two health routes are deliberately outside it. Keep the prefix in one constant anyway, so a version bump is one line:

```ts
// src/lib/api/config.ts
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3000';
export const API_PREFIX = '/api/v1';
export const apiUrl = (path: string) => `${API_BASE}${API_PREFIX}${path}`;
```

CORS is restrictive: the API allows exactly one origin, read from its `FRONTEND_URL`
(default `http://localhost:3100`). `credentials: true` is set, which the refresh cookie
needs — so your Axios client must send `withCredentials: true`.

### Folder layout

```
src/
  app/
    (auth)/login/page.tsx  register/  verify-email/  forgot-password/  reset-password/
    (app)/forms/page.tsx  forms/new/  forms/[formId]/edit/  forms/[formId]/preview/
          forms/[formId]/responses/  forms/[formId]/responses/[submissionId]/
          account/
    f/[slug]/page.tsx                 # public renderer — no app chrome, no auth
    layout.tsx  providers.tsx  globals.css
  components/
    ui/           # shadcn output — do not hand-edit beyond token wiring
    layout/       # AppShell, TopBar, UserMenu, SkipLink
    builder/      # FieldPalette, FieldCard, FieldList, FieldSettingsPanel, …
    renderer/     # FormRenderer and the five field renderers
    responses/    # ResponsesTable, AnswerCell, ResponseDetail
    common/       # EmptyState, StatusBadge, ConfirmDialog, ErrorState, PageHeader
  lib/
    api/          # client.ts, auth.ts, forms.ts, submissions.ts, public.ts, types.ts
    schema/       # form-schema types, zod schemas, field factories, ids.ts
    hooks/        # useAutosave, useFormDraft, useDebounce, useIdempotencyKey
    query-keys.ts  utils.ts
  mocks/          # MSW handlers + fixtures
```

---

## 3. Design system

The register is **clean and modern** — the Linear/Vercel family. Neutral greys, one accent colour, generous whitespace, crisp 1px borders, restrained motion, type that does the hierarchy work. Not playful, not dense. No gradients on surfaces, no glassmorphism, no decorative illustration, no emoji in the UI.

The public form page (`/f/:slug`) is calmer still: a single centred column on a tinted page background, large comfortable inputs, nothing competing with the questions.

### 3.1 Colour tokens

Put these in `globals.css`. They follow shadcn's variable contract, so every installed component picks them up automatically. Values are `H S% L%` triplets (shadcn consumes them inside `hsl()`).

```css
@layer base {
  :root {
    --background: 0 0% 100%;
    --foreground: 224 20% 12%;

    --card: 0 0% 100%;
    --card-foreground: 224 20% 12%;
    --popover: 0 0% 100%;
    --popover-foreground: 224 20% 12%;

    --primary: 243 75% 59%;          /* indigo — the single accent */
    --primary-foreground: 0 0% 100%;

    --secondary: 220 14% 96%;
    --secondary-foreground: 224 20% 20%;

    --muted: 220 14% 96%;
    --muted-foreground: 220 9% 46%;  /* 4.6:1 on --background — the floor for body text */

    --accent: 220 14% 96%;
    --accent-foreground: 224 20% 20%;

    --destructive: 0 72% 51%;
    --destructive-foreground: 0 0% 100%;

    --success: 142 71% 35%;
    --success-foreground: 0 0% 100%;
    --warning: 38 92% 42%;
    --warning-foreground: 0 0% 100%;

    --border: 220 13% 91%;
    --input: 220 13% 91%;
    --ring: 243 75% 59%;

    --radius: 0.625rem;              /* 10px */

    /* Public form surface — slightly tinted so the card lifts off it */
    --surface-sunken: 220 20% 97%;
  }

  .dark {
    --background: 224 24% 8%;
    --foreground: 220 14% 96%;

    --card: 224 22% 11%;
    --card-foreground: 220 14% 96%;
    --popover: 224 22% 11%;
    --popover-foreground: 220 14% 96%;

    --primary: 243 80% 68%;
    --primary-foreground: 224 24% 8%;

    --secondary: 223 18% 17%;
    --secondary-foreground: 220 14% 96%;

    --muted: 223 18% 17%;
    --muted-foreground: 220 10% 68%;  /* 5.3:1 on dark --background */

    --accent: 223 18% 17%;
    --accent-foreground: 220 14% 96%;

    --destructive: 0 72% 62%;
    --destructive-foreground: 224 24% 8%;

    --success: 142 60% 48%;
    --success-foreground: 224 24% 8%;
    --warning: 38 88% 58%;
    --warning-foreground: 224 24% 8%;

    --border: 223 16% 21%;
    --input: 223 16% 21%;
    --ring: 243 80% 68%;

    --surface-sunken: 224 26% 6%;
  }
}
```

Register `success`, `warning`, and `surface-sunken` in `tailwind.config.ts` alongside shadcn's defaults so `bg-success`, `text-warning`, `bg-surface-sunken` exist.

**Colour rules.** Indigo is the only accent — it means "primary action" or "focus" and nothing else. Status is carried by a badge with *text*, never by colour alone. Red is reserved for destructive actions and errors; never use it for a "published" or "live" state. Dark mode is a required deliverable, not polish: implement it with `next-themes`, default to `system`, and put the toggle in the user menu. The public form page respects the *respondent's* system preference and has no toggle.

### 3.2 Typography

Use `next/font` with Geist Sans (or Inter). Tabular numerals (`font-variant-numeric: tabular-nums`) on response counts, dates, and table numbers.

| Step | Size / line-height | Weight | Used for |
|---|---|---|---|
| Display | 30px / 36px | 600 | Auth page headings, public form title |
| H1 | 24px / 32px | 600 | Page titles (`My forms`, form title in builder header) |
| H2 | 18px / 28px | 600 | Section headings, dialog titles, response detail headings |
| Body | 14px / 20px | 400 | Default for everything — inputs, table cells, descriptions |
| Body-lg | 16px / 24px | 400 | Public form question labels and inputs (bigger on purpose) |
| Caption | 12px / 16px | 500 | Help text, autosave status, badges, table headers, field meta |

Line length is capped at `max-w-prose` for any paragraph of real prose (form descriptions, success messages, empty-state copy).

### 3.3 Spacing, radius, elevation, motion

- **Spacing:** 4px base. Use Tailwind's scale. Inside a card: `p-6` desktop, `p-4` mobile. Between stacked form fields: `space-y-5`. Between page sections: `space-y-8`. Page gutters: `px-4 md:px-6 lg:px-8`.
- **Radius:** `--radius` 10px. Inputs/buttons `rounded-md`, cards and dialogs `rounded-lg`, badges `rounded-full`.
- **Borders:** 1px `--border` is the default separator. Prefer a border over a shadow.
- **Elevation:** exactly two levels. Level 1 (`shadow-sm`) for cards that need lift — the public form card, the dragged field card. Level 2 (`shadow-lg`) for dialogs, popovers, drawers. Nothing else casts a shadow.
- **Motion:** 150ms for hover/colour, 200ms for enter/exit, `ease-out`. Transition `opacity`, `transform`, `background-color`, `border-color` — never `height`, `width`, or `all`. No bounce, no spring, no slide-in on page load. Wrap every non-essential animation in `@media (prefers-reduced-motion: reduce) { transition: none; animation: none; }`.

### 3.4 Layout primitives

**App shell** (authenticated routes). A 56px top bar, full-bleed, `border-b`: wordmark on the left linking to `/forms`, user menu on the right (name, Account, theme toggle, Log out). No sidebar — the product has four destinations and does not need one. Content is `max-w-6xl mx-auto px-4 md:px-6 lg:px-8 py-8`.

**Builder** (`/forms/:id/edit`) is the one full-width screen. Desktop (`lg` and up), a three-column grid under a sticky 56px builder header:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ← My forms   Untitled form            ● Saved    [Preview] [Publish ▾]   │ 56px, sticky
├────────────┬──────────────────────────────────┬──────────────────────────┤
│ PALETTE    │ CANVAS                           │ SETTINGS                 │
│ 240px      │ flexible, content max-w-2xl      │ 320px                    │
│ sticky     │ scrolls                          │ sticky                   │
└────────────┴──────────────────────────────────┴──────────────────────────┘
```

Below `lg`: canvas only, full width. The palette becomes a bottom `Sheet` opened by a floating "Add field" button; the settings panel becomes a right `Sheet` that opens when a field is selected. Both are the same components — do not fork the implementation.

**Public form** (`/f/:slug`): `bg-surface-sunken`, a single `max-w-xl mx-auto` card at `py-12`, no app chrome, no navigation, no footer links back into the product.

### 3.5 Bespoke components

Everything below is yours to build on top of shadcn primitives.

| Component | Responsibility |
|---|---|
| `AppShell` | Top bar + `<main id="content">` + skip link |
| `PageHeader` | Title, optional description, right-aligned action slot |
| `EmptyState` | `icon`, `title`, `description`, optional `action` — the only empty-state UI in the app |
| `ErrorState` | `title`, `description`, `onRetry` — used by every query error boundary |
| `StatusBadge` | `status: 'draft' \| 'published'` → neutral outline badge "Draft" / solid success badge "Published" |
| `ConfirmDialog` | `title`, `description`, `confirmLabel`, `destructive`, `onConfirm` — wraps `AlertDialog`; confirm button shows a spinner while pending |
| `AutosaveIndicator` | `state: 'idle' \| 'saving' \| 'saved' \| 'error'` → caption text with a dot. Idle renders nothing. Error renders "Unsaved changes" + a Retry button |
| `FieldPalette` | Five buttons, one per field type: icon, type name, one-line description. Click appends to the canvas and selects the new field |
| `FieldCard` | A field in the canvas: drag handle, type icon, label (or "Untitled question"), Required pill, overflow menu (Duplicate, Delete), selected ring. Keyboard-reorderable |
| `FieldList` | dnd-kit `SortableContext` wrapper around `FieldCard`s |
| `FieldSettingsPanel` | Settings for the selected field — shared fields plus a per-type section (§5.4) |
| `OptionsEditor` | Add/edit/remove/reorder options for choice fields, with per-option delete and an "Add option" button |
| `FormRenderer` | **The one** component that renders a form for answering. Used by `/f/:slug` and `/forms/:id/preview` (§6.8) |
| `ShareLinkCard` | Public URL, copy button with "Copied" feedback, "Open" link |
| `PublishDialog` | Confirms publish/republish; renders 422 publication errors as a fixable checklist |
| `ResponsesTable` | Paginated response table with snapshot-union columns |
| `AnswerCell` | Renders one answer value against the field definition from *that response's* snapshot |

### 3.6 States — apply these everywhere, without exception

- **Loading.** Skeletons that match the shape of the content they replace (card grid → card skeletons; table → row skeletons). A spinner is only ever allowed *inside* a button that is submitting. Never block a whole page on a spinner.
- **Empty.** `EmptyState` with a Lucide icon in a muted circle, a short headline, one explanatory sentence, and the primary action. Every list has one. Write real copy — "No forms yet" / "Create your first form and share it with a link." / `[Create form]`.
- **Error.** Field-level errors render inline beneath the input in `text-destructive text-caption`, with `aria-invalid` on the control and `role="alert"` on the message. Form-level and request errors render in an `Alert` above the submit button. Query errors render `ErrorState` with a working Retry. Never render a raw error object or an HTTP status code to the user.
- **Success.** Toasts (`sonner`) for background successes — saved, copied, deleted, published. Short, past tense, no exclamation marks. Destructive confirmations and multi-step results get inline confirmation instead of a toast.
- **Disabled.** Disable a submit button only while the request is in flight. Do **not** disable it for invalid input — let the user submit and show the errors, which is better for screen reader users.
- **Focus.** Every interactive element shows `focus-visible:ring-2 ring-ring ring-offset-2`. Never remove a focus ring. Shadcn gives you this; don't override it away.

### 3.7 Accessibility — required, not optional

These are acceptance criteria, not aspirations.

1. Every input has a real `<label>` with `htmlFor`. Placeholder text is never a label.
2. Help text and error messages are wired via `aria-describedby`; invalid controls carry `aria-invalid="true"`; error text has `role="alert"` so it is announced.
3. Required fields are marked both visually (`*` with `aria-hidden`) and semantically (`required` / `aria-required`), and the legend "* Required" appears once per form.
4. **Keyboard reordering of fields is a first-class path, not a fallback.** The drag handle is a real `<button>`; when focused, `↑`/`↓` move the field and the new position is announced via a live region ("Question 3 of 7, moved to position 2"). Use dnd-kit's `KeyboardSensor` with announcements configured.
5. Contrast: 4.5:1 for text, 3:1 for UI boundaries and focus rings, in **both** themes. The tokens above satisfy this — verify any colour you add.
6. Status is never communicated by colour alone — badges carry text, the autosave indicator carries text.
7. A "Skip to content" link is the first focusable element on every page.
8. Dialogs trap focus, close on `Escape`, and return focus to their trigger. Shadcn handles this; don't break it.
9. Route changes move focus to the page `<h1>` and announce the new page title.
10. The public form at `/f/:slug` must be completable start to finish with a keyboard and with a screen reader, on a phone. This is the single most important a11y surface in the product.

---

## 4. API contract

### 4.1 The response envelope

**Every** JSON response — success and failure — has this shape:

```ts
interface ResponseMeta {
  page?: number; limit?: number; total?: number; totalPages?: number;
  errors?: string[];            // validation messages, see §4.4
  [key: string]: unknown;
}

interface ApiResponse<T> {
  success: boolean;
  message: string;              // human-readable; default "Request successful"
  meta: ResponseMeta;
  data: T | null;
}
```

Success:

```json
{ "success": true, "message": "Request successful", "meta": {}, "data": { "id": "…" } }
```

Failure (HTTP status is preserved on the response itself):

```json
{ "success": false, "message": "Form not found", "meta": {}, "data": null }
```

Three things to know:

- **HTTP 204 and 304 return no body at all.** `DELETE /forms/:id` returns 204 with an empty body — do not try to parse an envelope from it.
- **Any 5xx is flattened to `"Internal server error"`.** You will never get a useful message from a server fault; show a generic failure state.
- **File downloads bypass the envelope.** CSV export returns a raw stream.

### 4.2 The client — unwrap exactly once

With Axios the envelope nests under Axios's own `data`, producing `response.data.data`. That must appear in exactly one file. No screen, hook, or component may ever write `.data.data`.

```ts
// src/lib/api/client.ts
import axios, { AxiosError } from 'axios';
import { apiUrl, API_BASE, API_PREFIX } from './config';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fieldErrors: string[] = [],
  ) { super(message); }
}

export const http = axios.create({ baseURL: `${API_BASE}${API_PREFIX}`, withCredentials: true });

// --- access token lives in memory only. Never localStorage, never a cookie you set. ---
let accessToken: string | null = null;
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const getAccessToken = () => accessToken;

http.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

http.interceptors.response.use(
  (res) => res,
  (error: AxiosError<{ message?: string; meta?: { errors?: string[] } }>) => {
    const status = error.response?.status ?? 0;
    const body = error.response?.data;
    throw new ApiError(
      status,
      body?.message ?? 'Something went wrong. Please try again.',
      body?.meta?.errors ?? [],
    );
  },
);

/** Unwraps the envelope. This is the ONLY place `.data.data` may appear. */
export async function request<T>(config: Parameters<typeof http.request>[0]): Promise<T> {
  const res = await http.request(config);
  return (res.data?.data ?? null) as T;
}

/** For list endpoints that also need `meta`. */
export async function requestWithMeta<T>(config: Parameters<typeof http.request>[0]) {
  const res = await http.request(config);
  return { data: (res.data?.data ?? null) as T, meta: res.data?.meta ?? {} };
}
```

### 4.3 Authentication — access token in memory, refresh in a cookie

Both halves exist now.

- `POST /auth/login` and `POST /auth/register` return `data.accessToken` (camelCase),
  `data.expiresIn` and `data.user`. The access token is a **15-minute** JWT sent as
  `Authorization: Bearer <token>`.
- The same two calls set a **refresh cookie**: `refresh_token`, HttpOnly, scoped to
  `path=/api/v1/auth`. Your JavaScript cannot read it, and should not try. It is sent
  automatically — which is the whole reason the client needs `withCredentials: true`.
- Access token payload is `{ sub, firstName, lastName, emailVerified }`. The verification
  flag is in the token now, so a verification banner needs no extra request.
- `POST /auth/refresh` exchanges the cookie for a new access token. **No request body and
  no Authorization header** — the cookie is the credential. It returns the same shape as
  login and rotates the cookie.
- `POST /auth/logout` clears the cookie and returns **204**.
- `GET /users/me` is the profile endpoint. **`GET /auth/me` has been removed** — use
  `/users/me`.

Build it like this:

```ts
// src/lib/api/auth.ts — single 401 handler
// In the response interceptor, before throwing ApiError:
//   if (status === 401 && !isRetry && !isRefreshCall(original)) {
//     try { await serializedRefresh(); return http.request(original); }
//     catch { setAccessToken(null); queryClient.clear(); router.replace('/login?expired=1'); }
//   }
```

`serializedRefresh()` must be a module-level single-flight promise: concurrent 401s await
one refresh call, never fire several. Exclude the refresh call itself from the retry, or a
failed refresh loops.

Rules that are not negotiable:

- The access token lives in a module variable. **Never** `localStorage` or
  `sessionStorage`. The refresh token is never in JavaScript at all.
- On logout, account change, or a failed refresh: `setAccessToken(null)` **and**
  `queryClient.clear()`. Leaking one user's cached forms into another session is the worst
  bug this app can have.
- Send `withCredentials: true` on every request, or refresh silently never works.

**What logout does and does not do.** The backend keeps no session records: the refresh
token is a self-contained JWT. Logout clears the cookie **on that device only** — it
cannot invalidate a token already issued elsewhere, and a password reset will not sign
other devices out. Do not build UI that promises "signed out everywhere"; see
`PENDING.md` §10.

Email verification gates form management (PRD §4): an unverified user can sign in, see
their account and resend verification, but not manage forms. Read `emailVerified` from
`GET /users/me`. Note the **server does not enforce this yet** — the guard is still to be
built — so treat the banner as a prompt, not as the security boundary.

### 4.4 Validation errors — structured, with field paths

Validation failures return **422** with structured errors you can map to inputs:

```json
{
  "success": false,
  "message": "\"Your name\" is required.",
  "meta": {
    "code": "VALIDATION_FAILED",
    "requestId": "c1f2…",
    "errors": [
      { "field": "fld_name", "rule": "required", "message": "\"Your name\" is required." },
      { "field": "schema.fields.0.label", "rule": "maxLength", "message": "…" }
    ]
  },
  "data": null
}
```

`meta.errors` is **`FieldError[]`** — `{ field, rule, message }`. `field` is a real path:
a DTO property (`title`), a nested path (`schema.fields.0.label`), or a form field id
(`fld_name`) for answer validation. **Build the server-error-to-field mapping layer** —
it works now.

Every error response also carries `meta.code` (a stable machine-readable string — branch
on this, never on `message`) and `meta.requestId`, which matches the `X-Request-Id`
response header and the server log line. Surface the requestId in your generic error
state; it is what makes a bug report actionable.

Therefore:

- **Inline, per-field errors** come from client-side Zod (§5.5) *and* from `meta.errors` —
  match on `field` and attach to the matching input.
- **Unmatched errors** (a path your form has no input for) render as a form-level list
  inside an `Alert`. In the publish dialog that list is the fixable checklist (§6.5).
- Send one unknown property and you get **422** with
  `rule: "whitelistValidation"` — the backend runs `forbidNonWhitelisted`. Never spread
  extra keys into a request body; strip to the exact DTO shape before sending.

**Error codes you will branch on:** `VALIDATION_FAILED`, `UNAUTHENTICATED`,
`TOKEN_INVALID`, `NOT_FOUND`, `FORM_CHANGED`, `DRAFT_CONFLICT`, `IDEMPOTENCY_CONFLICT`,
`PAYLOAD_TOO_LARGE`, `EXPORT_TOO_LARGE`, `RATE_LIMITED`, `INTERNAL_ERROR`.

### 4.5 Endpoint catalogue

Base URL: `http://localhost:3000/api/v1`. All authenticated routes need `Authorization: Bearer <token>`; only the routes marked Public do not. Health routes sit outside the prefix.

**Live** = implemented and usable now. **Mock** = specified by the PRD, not yet built — you implement the UI fully and back it with an MSW handler (§4.6).

As of this revision **21 of the 27 PRD endpoints are Live**; the six Mock ones are all in Auth.

#### Auth

| | Method · Path | Request | Response `data` | Errors | Status |
|---|---|---|---|---|---|
| Public | `POST /auth/register` | `{ firstName, lastName, email, password }` | `{ accessToken, expiresIn, user }` + sets refresh cookie | 422 validation, 409 email taken | **Live** · 201 |
| Public | `POST /auth/login` | `{ email, password }` | `{ accessToken, expiresIn, user }` + sets refresh cookie | 401 `"Invalid email or password."` | **Live** · 201 |
| Public | `POST /auth/refresh` | — (HttpOnly cookie, no body) | `{ accessToken, expiresIn, user }`, rotates the cookie | 401 `TOKEN_INVALID` | **Live** · 200 |
| Public | `POST /auth/logout` | — (cookie) | *empty body* | — | **Live** · 204 |
| Public | `POST /auth/verify-email` | `{ token }` | `null` | 400 invalid/expired token | Mock |
| | `POST /auth/resend-verification` | — | `null` | 429 | Mock |
| Public | `POST /auth/forgot-password` | `{ email }` | `null` — **always 200**, neutral response | 429 | Mock |
| Public | `POST /auth/reset-password` | `{ token, password }` | `null` | 400 invalid/expired token | Mock |
| Public | `GET /auth/google` · `GET /auth/google/callback` | browser redirect | — | — | Mock |

Password rules for the register form: **12–128 characters** (the PRD's rule; the register DTO still accepts 8 — use 12 in the UI). Name fields are each 1–50 characters. Email is trimmed and lowercased.

`/auth/refresh` and `/auth/logout` are marked Public because the **cookie** is the
credential, not the access token. Both are protected by an Origin check, so requests
from an origin other than `FRONTEND_URL` are rejected with 401 — a same-origin browser
call or a server-side call with no Origin header both pass.

Google sign-in: render the button, point it at `GET /auth/google`, and show a clear inline message when the callback reports that the email already belongs to a password account — the backend deliberately does **not** merge accounts by email, and the user must be told to use their original method.

#### Profile

| | Method · Path | Request | Response `data` | Status |
|---|---|---|---|---|
| | `GET /users/me` | — | `{ id, firstName, lastName, email, emailVerified, status, createdAt }` | **Live** |
| | `PATCH /users/me` | `{ firstName?, lastName? }` | updated user | **Live** |

Note the user shape: **`firstName` + `lastName`**, not the PRD's single `name`, and
`emailVerified` as a boolean rather than `emailVerifiedAt`. `PATCH` accepts those two
fields only — sending `email` or `password` is a 422 (`whitelistValidation`).

#### Forms (owner, all authenticated)

| | Method · Path | Request | Response `data` | Errors | Status |
|---|---|---|---|---|---|
| | `POST /forms` | `{ title?, description?, templateId? }` | `Form` | 422 | **Live** · 201 |
| | `GET /forms` | query: `search, page, limit, sort, order` | `Form[]` + pagination `meta` | — | **Live** |
| | `GET /forms/:formId` | — | `Form` | 400 bad UUID, 404 | **Live** |
| | `PATCH /forms/:formId` | `UpdateFormDto` | `Form` | 422 schema invalid, 404, **409 `DRAFT_CONFLICT`** | **Live** |
| | `DELETE /forms/:formId` | — | *empty body* | 404 | **Live** · 204 |
| | `POST /forms/:formId/publish` | `{ expectedDraftRevision }` | `Form` | 404, 409 stale, **422 not publishable** | **Live** · 201 |
| | `POST /forms/:formId/unpublish` | — | `Form` | 404 | **Live** · 201 |

`POST /forms` takes **either** a `title` **or** a `templateId`. With a `templateId` the
new form copies that template's schema, settings, title and description; passing a title
as well overrides it. Omitting both is a 422 naming `title`. The copy is a snapshot —
editing the template later never changes forms already created from it.

`GET /forms` query parameters — `sort` and `order` are server-side allowlists; sending anything else is a 422:

| Param | Allowed | Default |
|---|---|---|
| `search` | string ≤ 200 chars, matches title | — |
| `page` | integer ≥ 1 | `1` |
| `limit` | integer 1–100 | `20` |
| `sort` | `updatedAt` · `createdAt` · `title` | `updatedAt` |
| `order` | `ASC` · `DESC` | `DESC` |

Pagination arrives in `meta`: `{ page, limit, total, totalPages }`.

A form you do not own returns **404, never 403** — by design. Render "This form doesn't exist or you don't have access to it", not "Forbidden".

`POST /forms/:id/unpublish` clears the published snapshot and returns the form to `draft`
immediately. **`publicationVersion` is deliberately NOT reset** — republishing produces a
higher number, so a respondent holding a stale page still gets a 409 rather than
silently submitting against a different form.

#### Submissions (owner) — all **Live**

| Method · Path | Request | Response | Notes |
|---|---|---|---|
| `GET /forms/:formId/submissions` | `page, limit, from, to, sort, order` | `Submission[]` + pagination `meta` | `from`/`to` are UTC dates |
| `GET /forms/:formId/submissions/:submissionId` | — | `Submission` | includes its own `schemaSnapshot` |
| `DELETE /forms/:formId/submissions/:submissionId` | — | 204 | decrements the response count |
| `GET /forms/:formId/submissions/export` | `from, to` | CSV stream | capped at 10,000 rows; above that a 422 `EXPORT_TOO_LARGE` naming the count |

The export sets `Content-Disposition`, which CORS exposes — read the filename from it
rather than inventing one. Cells are RFC 4180 quoted and cells beginning `=`, `+`, `-` or
`@` are tab-prefixed to neutralise spreadsheet formula injection, so a leading tab in a
cell is intentional.

#### Templates — **Live**, not in the PRD

A shared catalogue of ready-made forms ("Customer care request", "Event RSVP"). Added on
request; `target.md` does not mention templates, so treat this section as the spec.

| Method · Path | Request | Response `data` | Errors |
|---|---|---|---|
| `GET /templates` | `page, limit, category, sort, order` | `Template[]` + pagination `meta` | 422 bad category |
| `GET /templates/:templateId` | — | `Template` | 400 bad UUID, 404 |
| `POST /templates` | `{ title, description?, category?, schema?, settings?, sortOrder? }` | `Template` | 422 |
| `PATCH /templates/:templateId` | same, all optional | `Template` | 422, 404 |
| `DELETE /templates/:templateId` | — | *empty body* | 404 · 204 |

```ts
type Template = {
  id: string;
  title: string;
  description: string | null;
  category: 'support' | 'feedback' | 'hr' | 'events' | 'other';
  schema: FormSchema;      // same shape as a form's draftSchema
  settings: FormSettings;
  fieldCount: number;      // convenience for the gallery card
};
```

- `category` is an allowlist; anything else is a 422. `sort` allows
  `sortOrder` · `title` · `createdAt`, default `sortOrder`.
- A template's `schema` is validated by the same rules a form's is, so a template can
  never hold a schema a form would reject.
- **To use one, do not call a template endpoint** — call `POST /forms` with
  `{ templateId }`. That returns an ordinary draft form.
- **The catalogue is currently empty and writable by any signed-in user.** There is no
  owner column and no admin role, so one user can edit or delete what everyone sees.
  Design the gallery read-first; treat authoring as an internal tool, not a user feature,
  until that is resolved.

#### Public — no authentication

| | Method · Path | Request | Response | Errors | Status |
|---|---|---|---|---|---|
| Public | `GET /public/forms/:slug` | — | `PublicForm` | 404 `"Form not found"` for unknown, unpublished, or deleted — one generic message | **Live** |
| Public | `POST /public/forms/:slug/submissions` | `{ publicationVersion, answers, honeypot }` | `{ id, submittedAt, successMessage }` | **409 `FORM_CHANGED`**, 409 `IDEMPOTENCY_CONFLICT`, 422 invalid answers, 413 too large, 429 rate limited | **Live** · 201 |

Submission request:

```json
{
  "publicationVersion": 1,
  "answers": { "fld_name": "Rohit", "fld_topics": ["opt_a", "opt_c"] },
  "honeypot": ""
}
```

- `Idempotency-Key` header is optional and scoped to the form for 24 hours. Generate one `crypto.randomUUID()` per submit *attempt* and **reuse it across retries of that attempt** — a new key on retry is how you get a duplicate response. Generate a fresh key only when the answers change.
- Rate limit is 10 submissions / minute / IP / form → **429** with `meta.code: RATE_LIMITED`. It is keyed on IP **and** form, so hitting the limit on one form does not block another. Show "Too many attempts. Please wait a moment and try again."
- Reusing an `Idempotency-Key` with a **different** payload is a **409 `IDEMPOTENCY_CONFLICT`** — generate a fresh key when the answers change, as below.
- The honeypot is a decoy input the server checks. A bot that fills it gets a success-looking response and nothing is stored. You just have to render the field correctly (§6.7).

#### Health

`GET /health/live`, `GET /health/ready` — operational only. The frontend never calls these.

### 4.6 Mocking

MSW handles every row marked **Mock** so the whole product is demonstrable before the backend lands. Start the worker from `src/app/providers.tsx` when `NEXT_PUBLIC_USE_MOCKS === 'true'`, and pass **unhandled requests through** so live endpoints hit the real API:

```ts
await worker.start({ onUnhandledRequest: 'bypass' });
```

Mock handlers must return the **real envelope** (`{ success, message, meta, data }`) and the real status codes, including the error paths — a 409 `FORM_CHANGED`, a 422 with `meta.errors`, a 429, and a >10,000-row export error. If the mocks only ever succeed, the error UI you build is untested fiction. Seed fixtures with: one draft form with all five field types, one published form with ~25 responses spanning two publication versions (so the snapshot-rendering behaviour in §6.10 is visible), and one empty draft.

---

## 5. Form schema contract

### 5.1 Types — copy these verbatim

```ts
// src/lib/schema/types.ts
export type FieldType = 'text' | 'textarea' | 'email' | 'multiple_choice' | 'checkbox';

export interface FieldOption { id: string; label: string }

export interface FieldValidation {
  minLength?: number;      // text, textarea
  maxLength?: number;      // text, textarea, email
  minSelections?: number;  // checkbox
  maxSelections?: number;  // checkbox
}

export interface FormField {
  id: string;
  type: FieldType;
  label: string;
  helpText?: string;
  placeholder?: string;
  required: boolean;                 // always present, never undefined
  options?: FieldOption[];           // multiple_choice and checkbox only
  validation?: FieldValidation;
}

export interface FormSchema { schemaVersion: 1; fields: FormField[] }

export interface FormSettings { submitText?: string; successMessage?: string }

export interface PublishedSnapshot {
  schemaVersion: 1;
  title: string;
  description: string | null;
  fields: FormField[];
  submitText: string;
  successMessage: string;
  publishedAt: string;               // ISO
}

export type FormStatus = 'draft' | 'published';

export interface Form {
  id: string;
  title: string;
  description: string | null;
  slug: string;
  status: FormStatus;
  draftSchema: FormSchema;
  draftSettings: FormSettings;
  draftRevision: number;
  publishedSnapshot: PublishedSnapshot | null;
  publicationVersion: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicForm {
  slug: string;
  publicationVersion: number;
  title: string;
  description: string | null;
  fields: FormField[];
  submitText: string;
  successMessage: string;
}

export type AnswerValue = string | string[];

export interface Submission {
  id: string;
  formId: string;
  answers: Record<string, AnswerValue>;
  schemaSnapshot: PublishedSnapshot;   // the snapshot THIS response was validated against
  publicationVersion: number;
  createdAt: string;
}

export const EMPTY_FORM_SCHEMA: FormSchema = { schemaVersion: 1, fields: [] };
```

`schemaVersion` is always `1`. Sending anything else is rejected with `"Only schemaVersion 1 is supported"`.

### 5.2 Limits — enforced server-side, mirror them in the UI

```ts
export const FORM_LIMITS = {
  MAX_FIELDS: 50,
  MAX_OPTIONS: 50,
  MAX_LABEL_LENGTH: 200,
  MAX_HELP_TEXT_LENGTH: 1000,
  MAX_ANSWER_LENGTH: 10_000,
  MAX_SCHEMA_BYTES: 262_144,   // 256 KiB
} as const;

export const STABLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
```

Also: form `title` 1–200 characters (trimmed), `description` ≤ 2000, `submitText` ≤ 50 (trimmed), `successMessage` ≤ 2000, `placeholder` ≤ 200.

Surface these in the builder before the server has to: disable "Add field" at 50 with a tooltip saying why, disable "Add option" at 50, show a character counter on label and help text when within 20 characters of the cap.

### 5.3 Stable IDs

Field and option IDs are permanent keys — they are the JSONB keys answers are stored under and the CSV column headers. They must match `^[A-Za-z0-9_-]{1,64}$`.

```ts
// src/lib/schema/ids.ts
const rand = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);
export const newFieldId  = () => `fld_${rand()}`;
export const newOptionId = () => `opt_${rand()}`;
```

Rules:

- IDs are generated **once**, when the field or option is created.
- **Editing a label never changes an ID.** This is what keeps historical responses readable.
- **Duplicating a field generates a new field ID and new IDs for every option.** Never copy IDs.
- Deleting a field orphans its past answers — that is correct and expected; old responses still render from their own snapshot.

### 5.4 Field types and their settings

Every type shares: `id`, `label` (≤200), `helpText?` (≤1000), `placeholder?` (≤200), `required` (boolean, always sent).

| Type | Answer shape | Type-specific settings | Renders as |
|---|---|---|---|
| `text` | `string` | `validation.minLength` 0–10000, `validation.maxLength` 1–10000 | single-line `Input` |
| `textarea` | `string` | `validation.minLength` 0–10000, `validation.maxLength` 1–10000 | `Textarea`, 4 rows, auto-grow |
| `email` | `string` | `validation.maxLength` only — **no min length** | `Input type="email" inputMode="email"` |
| `multiple_choice` | `string` (one option ID) | `options` — 1 to 50, each `{ id, label ≤200 }` | `RadioGroup` |
| `checkbox` | `string[]` (option IDs) | `options` 1–50, `validation.minSelections` ≥0, `validation.maxSelections` ≥1 | checkbox group |

The settings panel renders only the controls that apply to the selected type. Do not show a min-length control on an email field; do not show an options editor on a text field.

### 5.5 Client validation mirrors the server

Build `buildAnswerSchema(fields: FormField[]): ZodObject` in `src/lib/schema/answer-schema.ts`, producing per-field rules that match the server exactly:

- **text / textarea.** Required → trim, then reject empty (whitespace-only is invalid for a required field). Apply `minLength`/`maxLength`. Hard cap at 10,000 characters regardless.
- **email.** Required → non-empty; always a valid email format; apply `maxLength` if set.
- **multiple_choice.** Required → one of the defined option IDs. Optional and unanswered → omit the key entirely; do not send `null` or `""`.
- **checkbox.** Array of defined option IDs, no duplicates. Required → at least one. Apply `minSelections`/`maxSelections`.
- **Optional and unanswered fields are absent from `answers`.** Never send `null` for an unanswered optional field — the server treats explicit `null` on a required field as invalid, and an absent key as unanswered.

Mirror the schema validator too, so the builder flags problems before publish (these are the server's own messages — use them verbatim):

| Condition | Message |
|---|---|
| > 50 fields | `A form cannot have more than 50 fields.` |
| Duplicate field ID | `Duplicate field ID "<id>".` |
| Duplicate option ID | `Duplicate option ID "<id>" in "<label>".` |
| Option with blank label | `An option in "<label>" has no text.` |
| `minLength > maxLength` | `"<label>" has a minimum length longer than its maximum.` |
| `minSelections > maxSelections` | `"<label>" asks for more selections than it allows.` |
| `maxSelections >` option count | `"<label>" allows more selections than it has options.` |
| `minSelections >` option count | `"<label>" requires more selections than it has options.` |
| Schema > 256 KiB | `This form is too large to save.` |

Publish-only rules (these produce **422** on publish and must be surfaced in the publish dialog):

| Condition | Message |
|---|---|
| No title | `A title is required to publish.` |
| No fields | `Add at least one field to publish.` |
| Choice field with no options | `"<label>" needs at least one option.` |

Note the asymmetry, and respect it: **saving a draft is permissive** (an empty, untitled form autosaves fine — that is deliberate, so a half-built form is never lost). **Publishing is strict.** Never block autosave on publish-only rules.

---

## 6. Screens

Thirteen routes. Each section gives purpose, layout, data, and the states you must handle.

### 6.1 Auth layout — `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`

A shared centred layout: `bg-surface-sunken`, a `max-w-sm` card, wordmark above it, a single link beneath ("Already have an account? Log in"). No app chrome.

**`/login`** — email, password, submit, "Forgot password?" link, a `Separator` with "or", and "Continue with Google" (an `<a>` to `GET /auth/google`, not a fetch). On success: store the token in memory, invalidate `['user','me']`, push `/forms`. On 401 show the server's generic message in an `Alert` — never disclose whether the email exists. If `?expired=1` is present, show "Your session expired. Please log in again." Honour `?next=` for post-login redirect, but only accept same-origin relative paths.

**`/register`** — first name, last name, email, password (12–128, with a strength hint and a show/hide toggle). Validate with Zod on blur. 409 renders inline under the email field: "An account with this email already exists." On success, land on a "Check your email" state (not the dashboard) explaining that a verification link was sent, with a Resend button that is rate-limit aware and disabled for 60 seconds after each press.

**`/verify-email`** — reads `?token=`, POSTs on mount, and has exactly three states: verifying (skeleton), success (checkmark, "Email verified", button to `/forms`), failed (explanatory copy for invalid *or* expired — the server does not distinguish — plus a Resend action). Guard against React 18 StrictMode double-invocation; consuming a single-use token twice must not render a false failure.

**`/forgot-password`** — email, submit. **Always** shows the same confirmation regardless of whether the account exists; the response is deliberately neutral and your UI must not leak more than it does.

**`/reset-password`** — reads `?token=`, asks for a new password twice, submits `{ token, password }`. On success: a confirmation and a link to `/login`. **Do not claim other sessions were signed out** — with stateless refresh tokens the backend cannot do that (§4.3). On 400: "This reset link is invalid or has expired" with a link back to `/forgot-password`.

### 6.2 `/forms` — My forms

The dashboard and the app's home.

```
┌──────────────────────────────────────────────────────────────┐
│ My forms                                      [+ Create form]│
│ ┌────────────────────────┐  [Sort: Last updated ▾]           │
│ │ 🔍 Search forms…       │                                   │
│ └────────────────────────┘                                   │
├──────────────────────────────────────────────────────────────┤
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ Customer feedback              [Published]           [⋯] │ │
│ │ 24 responses · Updated 2 hours ago                       │ │
│ └──────────────────────────────────────────────────────────┘ │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ Event signup                   [Draft]               [⋯] │ │
│ │ No responses · Updated yesterday                         │ │
│ └──────────────────────────────────────────────────────────┘ │
├──────────────────────────────────────────────────────────────┤
│                    ‹ Prev   Page 1 of 3   Next ›             │
└──────────────────────────────────────────────────────────────┘
```

A vertical list of cards (not a grid — titles vary in length and a list scans better). Clicking a card opens the editor. The `⋯` menu holds: Edit, Preview, Copy link (published only), Responses, Publish/Unpublish, Delete.

- **Data:** `GET /forms` with `search`, `page`, `limit=20`, `sort`, `order`. Query key `['forms', { search, page, sort, order }]`. Debounce search 300ms and reset to page 1 on change. Keep `placeholderData: keepPreviousData` so paging doesn't flash.
- **Sort control** offers exactly: Last updated, Date created, Title (A–Z) — mapped to the allowlist in §4.5. Nothing else; the server rejects it.
- **Response count:** the list endpoint does not return one today. Render it from mock data where available and omit the line entirely when the value is absent — do not render "0 responses" for unknown.
- **States.** Loading: five card skeletons. Empty (no forms at all): `EmptyState` — `FileText` icon, "No forms yet", "Create your first form and share it with a link.", `[Create form]`. Empty (search found nothing): different copy — "No forms match "<term>"", with a Clear search action. Error: `ErrorState` with Retry.
- **Delete** opens `ConfirmDialog`: title "Delete this form?", body "This permanently deletes the form and all N responses. This can't be undone." The response-count sentence is required by the PRD — never ship a bare "Are you sure?". On success, toast "Form deleted" and invalidate `['forms']`.

### 6.3 `/forms/new` — Create form

A small focused page (or a dialog launched from the dashboard — either is fine, but pick one): title (required, 1–200) and optional description (≤2000). `POST /forms` → redirect straight to `/forms/{id}/edit`. Nothing else happens here; all real editing is in the builder.

### 6.4 `/forms/:formId/edit` — the builder

The centrepiece. Layout is in §3.4.

**Header (sticky, 56px):** back link to `/forms`; the form title as an inline-editable text input styled to look like a heading until focused; `AutosaveIndicator`; `[Preview]`; `[Publish]` (primary; reads "Publish changes" once published, with a dot when the draft differs from the snapshot); and a `⋯` menu with Copy link, Unpublish, Delete.

**Left — palette (240px).** Five buttons, one per field type, each with a Lucide icon and a one-line description:

| Type | Icon | Description |
|---|---|---|
| Short answer | `Type` | A single line of text |
| Paragraph | `AlignLeft` | A longer, multi-line answer |
| Email | `Mail` | A validated email address |
| Multiple choice | `CircleDot` | Pick one option |
| Checkboxes | `ListChecks` | Pick any number of options |

Clicking appends a field to the end of the canvas, selects it, and moves focus to the new field's label input in the settings panel. At 50 fields the buttons disable with a tooltip: "Forms can have at most 50 fields."

**Centre — canvas.** Form title and description at the top (editable in place), then the `FieldList`. Each `FieldCard` shows a drag handle, type icon, the label (or muted "Untitled question"), a "Required" pill when set, and a `⋯` menu (Duplicate, Delete). Clicking anywhere on the card selects it; the selected card gets `ring-2 ring-ring`. Below the list: a dashed "Add field" button that opens the palette on mobile.

Reordering uses dnd-kit with **both** a `PointerSensor` and a `KeyboardSensor`. While dragging, the original position shows a dashed placeholder and the dragged card lifts with `shadow-sm` and a slight scale. Keyboard: focus the handle, `Space` to pick up, `↑`/`↓` to move, `Space` to drop, `Escape` to cancel — and announce every move in a live region. Test this path before you consider the builder done.

**Right — settings panel (320px).** Empty state when nothing is selected: "Select a question to edit it." When a field is selected: field type shown as a read-only badge (changing type is not supported — delete and re-add), then Label, Help text, Placeholder (not for choice types), a Required `Switch`, and the per-type section from §5.4. For choice types, `OptionsEditor` with reorderable options, per-option delete (disabled at one remaining option), and "Add option". Footer actions: Duplicate, Delete.

**Autosave.** This is the hardest part of the screen; get it exactly right.

1. All edits mutate a **local draft** held in a `useFormDraft` reducer. The UI always renders local state — never wait for a server round trip to show a keystroke.
2. Debounce 800ms of inactivity, then `PATCH /forms/:id` with `{ expectedDraftRevision, title?, description?, schema?, settings? }`. Send `schema` and `settings` **whole** — PATCH replaces them wholesale, it is not a deep merge.
3. On success the server returns a new `draftRevision`. Store it; it is the `expectedDraftRevision` for the next save.
4. **Serialize saves.** Never have two PATCHes in flight for the same form. If edits arrive while a save is running, queue exactly one follow-up save.
5. Indicator: `saving` while in flight, `saved` for 2 seconds after success then back to `idle`, `error` on failure with a Retry button. There is also an `unsaved` beat while the debounce is pending — render that as `idle` to avoid flicker.
6. Flush the pending save on `beforeunload` and on route change away from the builder, and warn if a save is still pending.
7. **409 — someone else changed this form.** Do not retry, do not overwrite. Freeze autosave and show a persistent banner above the canvas:

   > **This form was changed somewhere else.** Your recent edits haven't been saved.
   > `[Reload the latest version]` `[Keep my version]`

   *Reload* refetches `GET /forms/:id`, replaces the local draft, and resumes autosave (the user loses their unsaved edits — say so in the button's confirm step). *Keep my version* refetches only to read the current `draftRevision`, re-sends the local draft with that revision, and resumes. Never silently pick one.
8. **422 on save** means the schema broke a cross-field rule (§5.5). `meta.errors` carries field paths like `fields.2.options.1.id` — attach what you can to inputs and show the rest in the banner area. Keep the local draft intact so nothing is lost.

**Keyboard shortcuts** (document them in a `?` dialog): `⌘/Ctrl+S` force-save now, `Delete`/`Backspace` deletes the selected field when focus is on the card, `⌘/Ctrl+D` duplicates it, `Escape` deselects, `↑`/`↓` move selection between fields.

### 6.5 Publishing

`[Publish]` opens `PublishDialog`. Before calling the API, run the client-side publish checks from §5.5 and, if any fail, render them as a checklist with each item linking to the offending field — do not send a request you know will fail.

When the checks pass, POST `/forms/:id/publish` with `{ expectedDraftRevision }`.

- **Success:** close the dialog, toast "Form published", and show `ShareLinkCard` inline in the builder header area with the public URL `{origin}/f/{slug}`, a Copy button (label flips to "Copied" for 2s and announces via live region), and an "Open" link with `target="_blank" rel="noopener"`.
- **422:** the draft is not publishable. Render `meta.errors` as the same fixable checklist and keep the dialog open.
- **409:** the draft changed elsewhere — reuse the §6.4.7 banner flow.

**Republishing** is the same call on an already-published form. Make the consequence explicit in the dialog: "Your changes go live immediately. Existing responses keep the labels they were submitted with."

**Unpublish** uses `ConfirmDialog`: "Unpublish this form? The public link will stop working immediately. Your responses are kept." This is Live and takes effect at once — the public page and submissions both 404 straight after.

### 6.6 `/forms/:formId/preview` — Preview

Renders the **draft** through the same `FormRenderer` as the public page, inside a preview chrome: a top bar with "Preview — this is how your form looks" and `[Back to editor]`, plus a device toggle (Desktop / Mobile) that constrains the width.

Submitting does nothing but show the success state locally. **No request is ever made.** There is no preview submission API, and preview must never store a response. If the draft has no fields, show "Add a question to see your preview."

### 6.7 `/f/:slug` — the public form

The most important screen in the product. No app chrome, no auth, no analytics, fast on a phone.

```
┌─────────────────────────────────────┐
│                                     │  bg-surface-sunken
│   ┌───────────────────────────────┐ │
│   │ Customer feedback             │ │  Display
│   │ We'd love to hear from you.   │ │  Body, muted
│   │ ─────────────────────────────  │ │
│   │ * Required                     │ │
│   │                                │ │
│   │ Your name *                    │ │  Body-lg label
│   │ ┌────────────────────────────┐ │ │
│   │ └────────────────────────────┘ │ │
│   │ As it appears on your badge    │ │  help text, muted caption
│   │                                │ │
│   │ Which topics interest you?     │ │
│   │ ☐ Design   ☐ Engineering  …    │ │
│   │ Choose up to 3                 │ │
│   │                                │ │
│   │          [     Submit     ]    │ │  full-width on mobile
│   └───────────────────────────────┘ │
└─────────────────────────────────────┘
```

- **Data:** `GET /public/forms/:slug`. Render this server-side where you can — it is a public page and first paint matters. 404 → a plain, friendly "This form isn't available" page: no product navigation, no sign-up prompt, no distinction between unknown, unpublished, and deleted (the server deliberately gives one generic message, and the UI must not leak more).
- **Submit:** `POST /public/forms/:slug/submissions` with `{ publicationVersion, answers, honeypot: '' }` plus an `Idempotency-Key` header held for the lifetime of the attempt.
- **Honeypot:** a real input named `honeypot`, wrapped in a visually-hidden container with `aria-hidden="true"`, `tabIndex={-1}`, and `autoComplete="off"`. **Do not** use `display:none` — some bots skip hidden inputs and some screen readers would still surface it. Use the standard `sr-only`-with-`aria-hidden` pattern, positioned off-screen.
- **Validation:** the Zod schema from §5.5, mode `onBlur` with `reValidateMode: 'onChange'`. On a failed submit, focus the first invalid field and announce the error count in a live region: "3 questions need your attention."
- **409 `FORM_CHANGED`:** the owner republished while this person was typing. **Preserve every answer.** Show a non-destructive `Alert` above the submit button: "This form was updated while you were filling it in. Please review your answers before submitting." with `[Review and reload]`. On reload, refetch the form and keep any answers whose field IDs still exist with a compatible type — dropping answers here is the failure mode to avoid.
- **422:** map `meta.errors` into the form-level `Alert` (there is no field path — §4.4) and re-run client validation, which will usually pinpoint the same problem inline.
- **413:** "Your answers are too long to submit." **429:** "Too many attempts. Please wait a moment and try again." Both keep all input.
- **Success:** replace the card content with the success state — a success-tinted check icon, "Thanks!", and the form's `successMessage` rendered **as plain text** (never `dangerouslySetInnerHTML`). No "Submit another response" button and no link back into the product.
- **Mobile:** 16px minimum font size on inputs so iOS doesn't zoom; 44px minimum tap targets; the submit button is full width below `sm`.

### 6.8 One renderer, two callers

`FormRenderer` is a single component used by both `/f/:slug` and `/forms/:id/preview`. This is a PRD requirement, not a suggestion — a preview that diverges from the real thing is worse than no preview.

```ts
interface FormRendererProps {
  title: string;
  description: string | null;
  fields: FormField[];
  submitText: string;
  successMessage: string;
  onSubmit: (answers: Record<string, AnswerValue>) => Promise<void>;
  disabled?: boolean;       // preview
  errorBanner?: ReactNode;  // 409 / 422 / 429 alerts, injected by the caller
}
```

The renderer owns layout, labels, help text, inline validation, and the success state. It does **not** know about slugs, HTTP, idempotency keys, or publication versions — the caller handles all of that and passes `onSubmit`.

### 6.9 `/forms/:formId/responses` — Responses

```
┌───────────────────────────────────────────────────────────────┐
│ ← Customer feedback                                           │
│ Responses · 24                      [From ▾][To ▾] [Export ▾] │
├───────────────────────────────────────────────────────────────┤
│ Submitted ↓        │ Your name  │ Topics          │           │
│ 11 Oct, 14:32 UTC  │ Rohit      │ Design, Eng…    │   [⋯]     │
│ 11 Oct, 09:15 UTC  │ Alex       │ Engineering     │   [⋯]     │
├───────────────────────────────────────────────────────────────┤
│                   ‹ Prev   Page 1 of 2   Next ›               │
└───────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /forms/:formId/submissions` with `page`, `limit=20`, `from`, `to`. Query key `['forms', formId, 'submissions', { page, from, to }]`.
- **Columns** are the **union of field IDs across the snapshots on the current page**, ordered by the latest snapshot's field order with any extinct fields appended. Cap visible columns at six and put the rest behind the detail view; the table scrolls horizontally inside its own `overflow-x-auto` container — the page body must never scroll sideways.
- **Duplicate labels** across snapshots are disambiguated with a short ID suffix, matching the CSV rule.
- **Cells** truncate to one line with a tooltip for the full value. `AnswerCell` resolves choice answers through **that row's own snapshot**, so an option renamed after a republish still shows the label the respondent actually saw. A field absent from a row's snapshot renders an em-dash, never "undefined".
- **Dates** render in UTC with an explicit "UTC" suffix, formatted with date-fns. The filters are UTC dates.
- **Row click** opens the detail (§6.10). The `⋯` menu holds Delete, behind `ConfirmDialog`: "Delete this response? This can't be undone and will reduce your response count."
- **Export** calls `GET /forms/:formId/submissions/export` with the current date filters, as a download — set `responseType: 'blob'` and trigger a download from the object URL (the CSV bypasses the envelope). Button shows a spinner while streaming. **Above 10,000 responses the server returns an actionable error**: surface it as a dialog telling the user to narrow the date range, with the filter controls focused. Do not silently truncate.
- **States.** Loading: table skeleton with the right column count. Empty, form published: "No responses yet" + `ShareLinkCard` so the obvious next action — share the link — is right there. Empty, form still draft: "Publish your form to start collecting responses" + `[Publish]`. Empty because of filters: "No responses in this date range" + Clear filters.

### 6.10 `/forms/:formId/responses/:submissionId` — Response detail

A right-side `Sheet` over the table on desktop, a full page on mobile (same component, same route — the route must be linkable and refreshable either way).

Header: submitted timestamp in UTC, and a caption noting which form version it was answered against ("Answered on version 2"). Body: every field **from that response's own `schemaSnapshot`**, in snapshot order — label, then the answer. Unanswered optional fields render "No answer" in muted text. Checkbox answers render as a list of resolved option labels. Footer: Previous / Next navigation through the current page of results, and Delete.

The snapshot rule is the whole point of this screen: a response submitted before a republish must keep rendering the labels and options it was submitted with. Never resolve an old answer against the current draft or the current snapshot.

### 6.11 `/account` — Account

A narrow single-column page. Shows name (editable — `PATCH /users/me` with `{ firstName, lastName }`, two inputs not one), email (read-only, with a caption that email changes aren't supported yet), and verification status — if unverified, an `Alert` with a Resend button. Below a separator, Log out. There is no account deletion and no password change in this MVP; don't add them.

### 6.12 Route protection

All `(app)` routes require a token. If there is none, redirect to `/login?next=<path>`. Because the token is in memory, a hard refresh starts unauthenticated — that is expected until refresh tokens land; show a brief auth-resolving skeleton rather than a login flash, and once `/auth/refresh` exists, attempt a silent refresh on boot before deciding. `/f/:slug` is never guarded.

---

## 7. Cross-cutting rules

### 7.1 Query keys and cache

```ts
// src/lib/query-keys.ts
export const qk = {
  user:  { me: () => ['user', 'me'] as const },
  forms: {
    all:    () => ['forms'] as const,
    list:   (p: FormListParams) => ['forms', 'list', p] as const,
    detail: (id: string) => ['forms', 'detail', id] as const,
    public: (slug: string) => ['forms', 'public', slug] as const,
  },
  submissions: {
    list:   (formId: string, p: SubmissionListParams) => ['forms', formId, 'submissions', 'list', p] as const,
    detail: (formId: string, id: string) => ['forms', formId, 'submissions', 'detail', id] as const,
  },
} as const;
```

Invalidation map:

| Action | Invalidate |
|---|---|
| Create form | `['forms']` |
| Autosave PATCH | nothing — write the server's response into `qk.forms.detail(id)` with `setQueryData`. Invalidating mid-typing would clobber the local draft. |
| Publish / unpublish | `qk.forms.detail(id)` and `['forms']` |
| Delete form | `['forms']`; remove `qk.forms.detail(id)` |
| Delete response | `['forms', formId, 'submissions']` and `qk.forms.detail(formId)` (response count) |

Defaults: `staleTime: 30_000`, `refetchOnWindowFocus: false`, `retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status < 500)` — never retry a 4xx, and **never** retry a PATCH, publish, or submission.

### 7.2 Cache isolation — mandatory

On logout, on a 401, and on any account change:

```ts
setAccessToken(null);
queryClient.clear();        // not removeQueries — clear everything
router.replace('/login');
```

Never persist the query cache to storage. Never share a `QueryClient` across users. One user seeing another's forms is the worst possible outcome for this app; this rule is what prevents it.

### 7.3 Safety and content

- All user-authored content — titles, descriptions, labels, help text, option labels, success messages, answers — is rendered as **text**. `dangerouslySetInnerHTML` must not appear anywhere in this codebase. No markdown rendering of user content.
- Never log request bodies, tokens, answers, or `Idempotency-Key` values. Strip any debug logging before the build.
- Never put a token in a URL, a query string, or `localStorage`.
- External links (the public form "Open" link) use `rel="noopener noreferrer"`.

### 7.4 Dates

All timestamps from the API are ISO UTC. Format with date-fns and **always label UTC** where an absolute time is shown (responses table, response detail, export filenames). Relative formatting (`formatDistanceToNow`) is fine on the dashboard's "Updated 2 hours ago", with the absolute UTC value in a `title`.

### 7.5 Toast copy

Short, past tense, sentence case, no exclamation marks: "Form published", "Link copied", "Form deleted", "Response deleted", "Changes saved". Errors get a toast only when there is no better inline home for them.

---

## 8. Build order

Work in these four phases. Each one ends with something demonstrable; do not start a phase before the previous one works.

**Phase 1 — foundation.** Scaffold, tokens and theme (light + dark), `AppShell`, `EmptyState`/`ErrorState`/`StatusBadge`/`ConfirmDialog`, the API client with the single unwrap and the 401 handler, MSW with fixtures, and all five auth screens. *Done when:* you can register, log in, land on an empty `/forms`, toggle the theme, and log out with the cache cleared.

**Phase 2 — dashboard and builder.** `/forms` list with search, sort, pagination, and delete; `/forms/new`; the three-pane builder with all five field types, selection, duplicate, delete, pointer **and keyboard** reordering, the settings panel, and autosave with the full indicator and 409 banner. *Done when:* you can build a form containing all five field types using only a keyboard, and a forced 409 shows the banner and recovers both ways.

**Phase 3 — publish and collect.** `PublishDialog` with the 422 checklist, `ShareLinkCard`, unpublish, `FormRenderer`, `/forms/:id/preview`, and `/f/:slug` with submission, honeypot, idempotency key, and the 409/422/413/429 paths. *Done when:* a published form can be filled in and submitted on a phone-sized viewport with a keyboard, and every error path has been triggered against the mocks.

**Phase 4 — responses, export, polish.** Responses table with snapshot-union columns and date filters, response detail with per-snapshot rendering, delete, CSV export including the >10,000 error, `/account`, then a full accessibility and dark-mode pass. *Done when:* the acceptance checklist below is fully ticked.

---

## 9. Acceptance checklist

Verify each item yourself before declaring the build complete. "It compiles" is not one of them.

**Journey**
- [ ] Register → verify (mocked) → create form → add all five field types → publish → open `/f/:slug` in a private window → submit → see the response in the table → open its detail → export CSV. End to end, no console errors.

**Concurrency — the two 409s**
- [ ] Builder 409: edit the same form in two tabs; the stale tab shows the banner, does not overwrite, and recovers correctly via *both* "Reload" and "Keep my version".
- [ ] Public 409 `FORM_CHANGED`: republish while a respondent has a half-filled form; **every typed answer survives** and the review prompt appears.

**Snapshots**
- [ ] A response submitted before a republish still renders its original labels and option text in both the table and the detail view.

**Validation**
- [ ] All five field types reject their invalid inputs client-side with messages matching §5.5.
- [ ] Optional unanswered fields are **absent** from the `answers` payload — confirm in the network tab. No `null`, no `""`.
- [ ] A draft with no title and no fields still autosaves; publishing it is blocked with the exact publish messages.
- [ ] No request body carries a key outside its DTO (otherwise: 422 `whitelistValidation`).

**Accessibility**
- [ ] A form can be built, reordered, and published using only a keyboard, with reorder moves announced.
- [ ] `/f/:slug` can be completed with a keyboard and with a screen reader on a 375px viewport.
- [ ] axe reports zero violations on `/forms`, the builder, and `/f/:slug`.
- [ ] Every input has a real label; errors carry `role="alert"` and `aria-invalid`; focus is never suppressed.
- [ ] Light and dark both pass 4.5:1 for text and 3:1 for focus rings.
- [ ] With `prefers-reduced-motion: reduce`, nothing animates.

**Correctness**
- [ ] `grep -r "\.data\.data" src/` matches only `src/lib/api/client.ts`.
- [ ] `grep -r "localStorage\|sessionStorage" src/` finds no token storage.
- [ ] `grep -r "dangerouslySetInnerHTML" src/` finds nothing.
- [ ] Logging out clears the query cache; logging in as a second user shows none of the first user's data.
- [ ] Every list has a real empty state with real copy; every query error has a working Retry.
- [ ] Retrying a failed submission reuses the same `Idempotency-Key`.
- [ ] Setting `NEXT_PUBLIC_USE_MOCKS=false` leaves every **Live** endpoint working against the real API.

---

## Appendix — backend behaviour worth knowing

Updated against the backend as of this revision. Most of the original quirks are gone;
what remains is listed honestly.

**Resolved since the first draft — do not design around these any more:**

| Was | Now |
|---|---|
| No `/api/v1` prefix | Every product route is prefixed; health is not |
| No refresh endpoint | `POST /auth/refresh` with an HttpOnly cookie |
| `/users/me` doesn't exist | Live; `GET /auth/me` has been **removed** |
| No email/verification flag | `emailVerified` is in the access token and on `/users/me` |
| `meta.errors` is `string[]` | `FieldError[]` with real field paths |
| Unknown body keys → 400 | **422** with `rule: "whitelistValidation"` |
| `unpublish` returns 501 | Live |
| Everything submission-related unbuilt | All 6 submission routes Live, CSV export included |

**Still true:**

| Behaviour | Where it's handled |
|---|---|
| API listens on port 3000, same as Next's default | §2 (run web on 3100) |
| Envelope nests under Axios's `data` → `.data.data` | §4.2 (unwrap once) |
| `DELETE` returns 204 with an empty body | §4.1 (don't parse) |
| 5xx messages are always "An unexpected error occurred." | §4.1 — show `meta.requestId` in the failure state |
| Slugs derive from the title plus a random suffix, not opaque | cosmetic; treat the slug as an opaque string and never parse it |
| A form you don't own returns 404, never 403 | §4.5 |
| CORS allows exactly one origin and requires `withCredentials` | §2, §4.3 |

**Not yet enforced by the server — do not rely on these:**

| Gap | Consequence for the UI |
|---|---|
| No verified-email guard on form routes | The verification banner is a prompt, not a boundary; an unverified user can still manage forms |
| Logout clears one device only; no revocation | Never promise "signed out everywhere" (§4.3) |
| Templates are writable by any signed-in user | Treat authoring as internal tooling (§4.5) |
| 6 auth routes still Mock | verify-email, resend-verification, forgot-password, reset-password, Google ×2 |

**User shape differs from the PRD.** The PRD specifies a single `name`; the API returns
`firstName` + `lastName`. Build against the API. If that changes it will be a breaking
change announced here.
