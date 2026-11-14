# OpenForms — Page Inventory

**13 pages total.** 5 auth · 6 app · 1 public · 1 account.

Full build detail lives in `frontend-spec.md`; response analytics in `frontend-analytics.md`. This file is the map.

---

## Auth — 5 pages

No app chrome. Centred `max-w-sm` card on a tinted background.

### 1. `/login`
- Email + password fields, submit button
- "Forgot password?" link
- Divider + "Continue with Google" (link to `GET /auth/google`)
- "Don't have an account? Register" link
- Error alert for 401 (generic — never reveal whether the email exists)
- "Your session expired" notice when arriving with `?expired=1`

### 2. `/register`
- First name, last name, email, password (12–128 chars, show/hide toggle, strength hint)
- Submit button
- "Already have an account? Log in" link
- Inline 409 error under email: "An account with this email already exists"
- **On success → "Check your email" state** with a Resend button (60s cooldown), not a redirect

### 3. `/verify-email`
- Reads `?token=` and verifies on mount
- Three states only: verifying (skeleton) · verified (checkmark + button to `/forms`) · failed (explainer covering both invalid and expired, plus Resend)

### 4. `/forgot-password`
- Email field + submit
- Always shows the same confirmation whether or not the account exists

### 5. `/reset-password`
- Reads `?token=`, new password entered twice
- Success: confirmation noting all other sessions were signed out, link to `/login`
- Failure: "This link is invalid or has expired" + link back to `/forgot-password`

---

## App — 6 pages

Top bar (wordmark · user menu · theme toggle), content `max-w-6xl`.

### 6. `/forms` — My forms *(home)*
- Page header: "My forms" + `[+ Create form]`
- Search input (debounced 300ms) + sort dropdown: Last updated · Date created · Title A–Z
- Vertical list of form cards — title, status badge (Draft/Published), response count, "Updated X ago", `⋯` menu (Edit, Preview, Copy link, Responses, Publish/Unpublish, Delete)
- Pagination (20 per page)
- Empty state: "No forms yet" + Create form
- Empty-search state: "No forms match …" + Clear search
- Delete confirm dialog stating the response count that will also be deleted

### 7. `/forms/new` — Create form
- Title (required, 1–200) + optional description (≤2000)
- Create button → redirects straight to the builder
- Nothing else; all real editing happens in the builder

### 8. `/forms/:formId/edit` — Builder *(the centrepiece)*
Full width, three panes under a sticky header.

- **Header:** back link · inline-editable title · autosave indicator (Saving/Saved/Unsaved–Retry) · `[Preview]` · `[Publish]` · `⋯` (Copy link, Unpublish, Delete)
- **Left pane (240px) — palette:** five field buttons — Short answer, Paragraph, Email, Multiple choice, Checkboxes. Disabled at 50 fields.
- **Centre — canvas:** editable form title + description, then the field list. Each card: drag handle, type icon, label, Required pill, `⋯` (Duplicate, Delete), selected ring. Drag **and** keyboard reorder.
- **Right pane (320px) — settings:** for the selected field — Label, Help text, Placeholder, Required switch, plus type-specific controls (min/max length, or the options editor with min/max selections)
- **Autosave:** 800ms debounce, sends `expectedDraftRevision`
- **409 banner:** "This form was changed somewhere else" + `[Reload latest]` / `[Keep my version]`
- Mobile: canvas only; palette and settings become drawers

### 9. `/forms/:formId/preview` — Preview
- Preview bar: "This is how your form looks" + `[Back to editor]` + Desktop/Mobile toggle
- Renders the **draft** through the same renderer as the public page
- Submitting shows the success state locally — **no request is ever made**

### 10. `/forms/:formId/responses` — Responses
- Two tabs: **Summary** (analytics — see `frontend-analytics.md`) and **Responses** (the table below)
- Header: form title, response count, date From/To filters, `[Export CSV]` — filters apply to both tabs
- Table: Submitted (UTC) + one column per field, drawn from the union of response snapshots (max 6 visible, scrolls horizontally)
- Row click opens the detail; `⋯` menu holds Delete
- Pagination (20 per page)
- Three empty states: no responses yet (+ share link card) · form still draft (+ Publish) · no results for the date filter (+ Clear)
- Export error dialog when above 10,000 responses

### 11. `/forms/:formId/responses/:submissionId` — Response detail
- Side sheet on desktop, full page on mobile — linkable either way
- Submitted timestamp (UTC) + which form version it was answered against
- Every question and answer **rendered from that response's own snapshot**, so old labels survive republishing
- Unanswered optional fields show "No answer"
- Previous / Next navigation + Delete

### 12. `/account` — Account
- Name (editable) · email (read-only, with a note that changes aren't supported) · verification status with Resend if unverified
- Log out
- No password change, no account deletion

---

## Public — 1 page

### 13. `/f/:slug` — Public form *(the most important screen)*
- No app chrome, no navigation, no sign-up prompt
- Centred card: title, description, "* Required" legend
- The published questions, rendered larger and more comfortably than in the dashboard
- Submit button (full width on mobile)
- Hidden honeypot field
- Success state: checkmark + the form's own success message. No "submit another", no links back into the product
- 404 state: "This form isn't available" — one generic message for unknown, unpublished, and deleted
- Must be completable on a phone with a keyboard and a screen reader

---

## Shared across pages

`AppShell` · `EmptyState` · `ErrorState` · `StatusBadge` · `ConfirmDialog` · `ShareLinkCard` · `AutosaveIndicator` · `PublishDialog` · **`FormRenderer`** — the single component used by *both* `/f/:slug` and `/forms/:id/preview`.
