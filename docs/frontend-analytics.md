# OpenForms — Response Analytics

**Where it lives:** a **Summary** tab on `/forms/:formId/responses`, beside the existing **Responses** table. Same route, same date filters, `?tab=summary` so it's linkable. Summary is the default tab once a form has responses; the table is the default when it has none.

Everything below is derivable from data the system already stores. §6 lists the API this needs — build it when you're ready; until then the UI is mocked.

---

## 1. What the data allows

Each submission stores exactly: `id`, `formId`, `answers`, `schemaSnapshot`, `publicationVersion`, `createdAt`. No IP, no user-agent, no view tracking, no start time, no identity.

Two rules that govern every number on this page:

- **Resolve every answer through its own response's `schemaSnapshot`.** An option renamed after a republish must still count under the label the respondent actually saw. Never aggregate against the current draft.
- **Every question has its own denominator.** A question added in v2 was never shown to v1 respondents. Its percentages are out of the responses that *could* have answered it — not the form total. Say so on the card.

---

## 2. Headline — KPI row

Four stat tiles across the top. These are numbers, not charts: a one-bar bar chart is the wrong form for a single value.

| Tile | Value | Delta |
|---|---|---|
| Total responses | count in the selected range | vs the previous equal-length period, signed |
| Completion rate | % of responses that answered every required *and* optional question | — |
| Average per day | responses ÷ days in range, 1 decimal | — |
| Latest response | relative ("2 hours ago"), absolute UTC in `title` | — |

Tile contract: label in sentence case · value in semibold sans with **proportional** figures (not tabular — tabular looks loose at display size) · optional signed delta naming its comparison period. Up is good here, so positive deltas take the success token.

When the range holds zero responses, render the empty state instead of a row of zeros.

---

## 3. Responses over time

One chart, one series.

- **Form:** vertical columns when the range buckets to ≤ 31 points (daily), a line when it's more (weekly or monthly buckets). Never both at once.
- **Bucketing:** daily up to 90 days, weekly up to a year, monthly beyond. Bucket in **UTC** and label the axis "UTC".
- **Marks:** columns ≤ 24px thick with a 4px rounded cap and a square baseline, 2px surface gap between neighbours; or a 2px line with ≥ 8px end marker. Gridlines hairline, 1px, solid, one step off the surface.
- **Color:** a single hue — the primary accent. **No legend** (one series; the title already says what's plotted) and no categorical palette anywhere on this page.
- **Labels:** y-axis ticks rounded to clean comma'd numbers. Direct-label only the peak. Never a number on every column.
- **Hover:** crosshair + tooltip giving the bucket date and exact count. The hit target is wider than the mark.
- **Empty days render as zero**, not as gaps — a missing bucket reads as missing data.

Beneath it, a one-line summary: "Peak: 14 responses on 8 Oct · First response 2 Oct · Latest 11 Oct (UTC)."

---

## 4. Per-question breakdown — the part worth building

One card per question, in the order of the **latest** snapshot, with questions that exist only in older snapshots appended at the end and flagged.

Every card header carries: the question label, a type icon, and `N of M answered (72%)`.

### `multiple_choice`

Horizontal bar list, sorted by count descending.

- One bar per option: label on the left, bar, then `count (percent%)` at the tip.
- Single hue, ≤ 24px thick, 4px rounded data-end, 2px surface gap between bars.
- Percent denominator = responses that answered this question. State it in the card footer: "% of the 41 people who answered."
- **More than 7 options:** show the top 7 and fold the rest into "Other (n)", with a "Show all" toggle that swaps the card for a plain table. Never generate more colors.
- Unanswered responses are *not* a bar — they live in the header's answer rate.

### `checkbox`

Same bar list, plus one extra line and one critical disclosure.

- Bars show **% of respondents who selected this option**, so the percentages sum above 100. Put that in words under the chart: "Respondents could pick more than one — percentages don't total 100."
- Card footer adds: "Average selections per respondent: 2.3."

### `text` / `textarea`

No aggregate is honest here. The card shows:

- Answer rate
- Average answer length, in characters
- The 5 most recent answers as a plain list, each truncated to one line with the full text in a tooltip, and a "View all in table" link that jumps to the Responses tab filtered to that column

**No word clouds.** They encode nothing reliably, they're unreadable with a screen reader, and they imply analysis that isn't happening.

### `email`

Answer rate, plus an optional top-5 domains bar list using the same mark spec. Never display the addresses themselves in aggregate view.

---

## 5. Form versions

A small card, shown **only when responses span more than one `publicationVersion`**:

- A row per version: "Version 2 — 31 responses — published 8 Oct" with a thin proportional track so the split is visible at a glance.
- One sentence explaining why it matters: "Questions added or changed between versions were only seen by some respondents. Each question's percentages use its own denominator."

This card is the honest footnote that keeps every other number on the page trustworthy.

---

## 6. The API this needs

One endpoint, server-computed over the owner's full filtered set — not over a page of 20, and not by fetching every response into the browser.

```
GET /forms/:formId/submissions/stats?from=&to=
```

```jsonc
{
  "range": { "from": "2026-10-01", "to": "2026-10-11", "bucket": "day" },
  "totals": {
    "responses": 41,
    "previousPeriodResponses": 28,
    "completionRate": 0.78,
    "averagePerDay": 3.7,
    "firstResponseAt": "2026-10-02T09:12:00Z",
    "latestResponseAt": "2026-10-11T14:32:00Z"
  },
  "timeline": [ { "bucket": "2026-10-02", "count": 3 } ],
  "versions": [ { "publicationVersion": 2, "count": 31, "publishedAt": "2026-10-08T10:00:00Z" } ],
  "fields": [
    {
      "id": "fld_topics",
      "type": "checkbox",
      "label": "Which topics interest you?",      // from the latest snapshot that contains it
      "presentInVersions": [1, 2],
      "eligible": 41,                              // responses whose snapshot had this field
      "answered": 33,
      "averageSelections": 2.3,
      "options": [ { "id": "opt_design", "label": "Design", "count": 21 } ]
    },
    {
      "id": "fld_feedback",
      "type": "textarea",
      "label": "Anything else?",
      "presentInVersions": [2],
      "eligible": 31,
      "answered": 12,
      "averageLength": 184,
      "recent": [ { "submissionId": "…", "value": "…", "createdAt": "…" } ]
    }
  ]
}
```

Notes for whoever builds it: resolve option labels per-response from `schemaSnapshot` before counting; `eligible` is what every percentage divides by; cap `recent` at 5; return `fields` in latest-snapshot order with extinct fields last.

Until it exists, MSW serves this shape. Fixtures must include a form whose responses span two publication versions, with one question added in v2 and one option renamed — otherwise the denominator and snapshot behaviour never gets exercised.

---

## 7. Chart conventions

Applies to every chart on this page.

- **Single series everywhere.** One hue — the primary accent — against a recessive gray grid. There is no categorical palette on this page and no chart needs a legend.
- **No pie charts, no donuts, no gauges, no dual axes, no 3D, no gradients on marks.**
- **Never stack unrelated measures.** Two measures of different scale are two charts.
- **Sort bars by value descending**, not by option order — the reader's job is magnitude.
- **Dark mode is a separate choice, not a flipped palette.** Pick the hue step that passes contrast against the dark surface and verify it.
- **Every chart has a table view.** A "View as table" toggle on each card renders the same numbers as a real `<table>` with a caption. This is how the page stays usable with a screen reader, and it is required, not optional.
- Chart text — labels, values, axis ticks — uses text tokens, never the series color.
- Axis ticks and table columns of numbers use `tabular-nums`; standalone stat-tile values do not.
- Respect `prefers-reduced-motion`: no entry animation on marks.

---

## 8. Empty and partial states

| Condition | What to show |
|---|---|
| Form is still a draft | "Publish your form to start collecting responses" + `[Publish]` |
| Published, zero responses | "No responses yet" + the share-link card |
| Zero responses in the selected range | "No responses between 1–11 Oct" + Clear filters — keep the filter controls visible |
| A question nobody answered | Keep the card; show "0 of 41 answered" and no chart |
| Fewer than 5 responses total | Show the numbers but suppress percentages, with the caption "Too few responses to show percentages" |

That last row matters: a single response rendering as "100%" is the fastest way to make the whole page look untrustworthy.

---

## 9. Deliberately not included

These are not oversights. The data to support them does not exist, and inventing it would be worse than omitting it.

| Metric | Why not |
|---|---|
| Views, conversion rate, drop-off | Nothing records a form being opened |
| Time to complete | No start timestamp |
| Per-question abandonment | Partial submissions are never stored |
| Device, browser, country | IP and user-agent storage is off by default |
| Unique or returning respondents | Submissions are fully anonymous |
| Sentiment or AI summary of text answers | Out of MVP scope |

If one of these is wanted later, it needs a backend change first — not a frontend estimate.
