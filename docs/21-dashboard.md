# 21 — Dashboard & analytics endpoints

## Why

Two different things get called "the dashboard", and they need separate endpoints.

1. **Account overview** — `GET /dashboard`. Totals across everything a user owns. This
   exists in no spec today: `frontend-pages.md:47` marks `/forms` itself as *(home)* and
   `frontend-spec.md:875` calls that list "the dashboard". There is no cross-form metrics
   page anywhere. **This document is the design.**
2. **Per-form analytics** — `GET /forms/:formId/submissions/stats`. Already specified in
   [`frontend-analytics.md`](./frontend-analytics.md) §6, which says the UI is mocked
   until this ships. We implement that contract verbatim.

Neither is in PRD §12. Both are deliberate additions, like templates (§9 of
[`PENDING.md`](./PENDING.md)).

**Read this before starting:** there is no aggregation anywhere in this codebase. Grepping
`src/` for `groupBy`, `getRawMany`, `loadRelationCountAndMap` and `COUNT(` returns exactly
one hit — `qb.getCount()` in `exportCsv`, for the row cap. Everything here is new ground,
so take the verification steps seriously.

---

## 0. Two gaps that block the obvious approach

### `Form` has no `submissions` relation

[`15-forms.md:246`](./15-forms.md) tells you to write:

```ts
qb.loadRelationCountAndMap('form.submissionCount', 'form.submissions');
```

**That would throw at runtime.** There is no `@OneToMany` anywhere in `src/` — the
relation exists only one way, from `Submission.form`. `FormsService.findAll` also uses the
repository `findAndCount` API, which cannot attach a relation count at all.

So "responses per form" is net-new work. **Compute it inside the dashboard query** with
one `GROUP BY form_id`, rather than refactoring `FormsService.findAll` onto a
QueryBuilder. That keeps this change reviewable.

The forms-list count gap stays open: `frontend-pages.md:50` expects a count on each card,
and `frontend-spec.md` is honest that the endpoint does not return one. Separate change,
separate PR.

### `schemaSnapshot` is a full copy of the form on every row

The `fields` block of §6 must read it per row to resolve option labels. A form with 10,000
responses means deserialising 10,000 copies of an identical schema.

**Never call `getMany()` for stats.** Project only the columns you need — step 5 shows how.

---

## 1. A shared date-bucketing helper

Both endpoints bucket by UTC day, and `frontend-analytics.md:47` requires that **empty
days render as zero, not as gaps**. Zero-filling in SQL (`generate_series`) works, but it
puts date arithmetic somewhere it cannot be unit-tested. Do it in TypeScript.

```ts
// src/common/helpers/time-bucket.helper.ts
export type BucketSize = 'day' | 'week' | 'month';

export interface TimeBucket {
  /** ISO date, e.g. '2026-10-02' — the bucket's first day, UTC. */
  bucket: string;
  count: number;
}

const DAY_MS = 86_400_000;

/** frontend-analytics.md:42 — daily up to 90 days, weekly up to a year, monthly beyond. */
export function pickBucketSize(from: Date, to: Date): BucketSize {
  const days = Math.ceil((to.getTime() - from.getTime()) / DAY_MS);

  if (days <= 90) return 'day';
  if (days <= 365) return 'week';
  return 'month';
}

/**
 * YYYY-MM-DD in UTC.
 *
 * Not `toISOString().slice(0, 10)` on a date built from local parts, and not
 * `getDate()` — both silently shift the day in any timezone west of UTC.
 */
const utcDay = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`;

/**
 * Turns sparse database rows into a dense, ascending series.
 *
 * Postgres returns only the days that HAVE rows. A chart drawn straight from
 * that has invisible gaps where a quiet day should be a zero column — and it
 * looks entirely plausible, which is what makes it dangerous.
 */
export function zeroFill(
  rows: { bucket: string; count: number }[],
  from: Date,
  to: Date,
  size: BucketSize = 'day',
): TimeBucket[] {
  const counts = new Map(rows.map((row) => [row.bucket, row.count]));
  const out: TimeBucket[] = [];

  const cursor = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()),
  );

  while (cursor <= to) {
    out.push({ bucket: utcDay(cursor), count: counts.get(utcDay(cursor)) ?? 0 });

    if (size === 'day') cursor.setUTCDate(cursor.getUTCDate() + 1);
    else if (size === 'week') cursor.setUTCDate(cursor.getUTCDate() + 7);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return out;
}
```

> **Why `Date.UTC` and `getUTC*` throughout.** `new Date('2026-10-02')` parses as UTC
> midnight, but `.getDate()` returns the *local* day. In any timezone west of UTC that is
> the previous date, and your first bucket silently shifts by one. There is one timezone
> in this system and it is UTC (PRD §10).

Export it from `src/common/index.ts`.

---

## 2. Share the two private helpers in `SubmissionsService`

`ownedSubmissionQuery` (`submissions.service.ts:317`) is the single ownership predicate in
the submissions module, and the stats service needs it. It is `private` today.

```diff
// src/modules/submissions/submissions.service.ts

-  private ownedSubmissionQuery(
+  /** Shared with SubmissionStatsService — ownership lives in ONE place. */
+  ownedSubmissionQuery(
     formId: string,
     userId: string,
   ): SelectQueryBuilder<Submission> { … }

-  private applyDateRange(
+  applyDateRange(
     qb: SelectQueryBuilder<Submission>,
-    query: QuerySubmissionsDto,
+    query: Pick<QuerySubmissionsDto, 'from' | 'to'>,
   ): void { … }
```

Widening `applyDateRange`'s parameter to `Pick<…>` lets a stats DTO reuse it without
inheriting pagination fields it has no use for.

> **Do not copy the predicate into the new service.** PRD §3 requires ownership in the
> query itself, and the day there are two copies is the day one of them is missed.

---

## 3. `GET /dashboard` — the response shape

```ts
// src/modules/dashboard/dto/dashboard-response.dto.ts
import type { TimeBucket } from '../../../common/helpers/time-bucket.helper';
import type { FormStatus } from '../../forms/entities/form.entity';

export interface DashboardTotals {
  forms: number;
  publishedForms: number;
  draftForms: number;
  submissions: number;
  submissionsLast7Days: number;
  /** For the delta. The client computes the percentage; the server does not round. */
  submissionsPrevious7Days: number;
  submissionsLast30Days: number;
}

export interface TopForm {
  id: string;
  title: string;
  slug: string;
  status: FormStatus;
  submissionCount: number;
  lastSubmissionAt: string | null;
}

/**
 * No `answers` field, deliberately.
 *
 * This renders on a landing page, and answers are the most sensitive data in
 * the system (PRD §9). An id and a timestamp are enough to link through to the
 * detail view, which is ownership-checked.
 */
export interface RecentSubmission {
  id: string;
  formId: string;
  formTitle: string;
  createdAt: string;
}

export interface NeedsAttention {
  publishedWithNoResponses: {
    id: string; title: string; slug: string; publishedAt: string | null;
  }[];
  draftsWithNoFields: { id: string; title: string; updatedAt: string }[];
  editedSincePublished: {
    id: string; title: string; draftRevision: number; publicationVersion: number;
  }[];
}

export class DashboardResponseDto {
  totals: DashboardTotals;
  /** Last 30 days, UTC, zero-filled, ascending. Always exactly 30 entries. */
  timeline: TimeBucket[];
  topForms: TopForm[];
  recentSubmissions: RecentSubmission[];
  needsAttention: NeedsAttention;
}
```

A worked example:

```jsonc
{
  "totals": {
    "forms": 12, "publishedForms": 5, "draftForms": 7,
    "submissions": 438,
    "submissionsLast7Days": 27, "submissionsPrevious7Days": 19,
    "submissionsLast30Days": 104
  },
  "timeline": [
    { "bucket": "2026-09-21", "count": 0 },
    { "bucket": "2026-09-22", "count": 3 }
  ],
  "topForms": [
    { "id": "…", "title": "Customer care request", "slug": "customer-care-8c23",
      "status": "published", "submissionCount": 201,
      "lastSubmissionAt": "2026-10-20T09:14:02.511Z" }
  ],
  "recentSubmissions": [
    { "id": "…", "formId": "…", "formTitle": "Event RSVP",
      "createdAt": "2026-10-20T09:14:02.511Z" }
  ],
  "needsAttention": {
    "publishedWithNoResponses": [],
    "draftsWithNoFields": [{ "id": "…", "title": "Untitled", "updatedAt": "…" }],
    "editedSincePublished": []
  }
}
```

### One field that cannot be computed exactly

`editedSincePublished` wants "has unpublished changes". There is no stored *draftRevision
at publish time* — `draftRevision` increments on every autosave and `publish()` does not
reset it. Approximate with:

```
status = 'published' AND updatedAt > publishedAt
```

and **label the UI "edited since publishing"**, not "has unpublished changes". Publishing
itself writes `updatedBy`/`updatedAt`, so this can produce a false positive for a few
seconds after a publish. The cost is a stale hint, not a wrong action. Exact tracking
would need a `published_draft_revision` column — out of scope here.

---

## 4. `GET /dashboard` — the service

```ts
// src/modules/dashboard/dashboard.service.ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { zeroFill } from '../../common/helpers/time-bucket.helper';
import { Form, FormStatus } from '../forms/entities/form.entity';
import { Submission } from '../submissions/entities/submission.entity';
import type { DashboardResponseDto, NeedsAttention } from './dto/dashboard-response.dto';

const DAY_MS = 86_400_000;
const TIMELINE_DAYS = 30;
const TOP_FORMS = 5;
const RECENT_SUBMISSIONS = 5;
const ATTENTION_LIMIT = 5;

interface FormCountRow {
  formId: string;
  count: number;
  lastAt: Date | null;
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectRepository(Form) private readonly formRepo: Repository<Form>,
    @InjectRepository(Submission)
    private readonly submissionRepo: Repository<Submission>,
  ) {}

  async getOverview(userId: string): Promise<DashboardResponseDto> {
    const now = new Date();
    const since = (days: number) => new Date(now.getTime() - days * DAY_MS);

    // Every form the user owns, once. The attention lists are derived from
    // this in memory rather than three more round trips — a user has tens of
    // forms, not thousands. `find` excludes soft-deleted rows.
    const forms = await this.formRepo.find({ where: { createdBy: userId } });
    const formIds = forms.map((form) => form.id);

    // Short-circuit: a new account owns nothing, and every query below would
    // become `IN ()`, which Postgres rejects outright.
    if (formIds.length === 0) return this.emptyOverview(now);

    const [counts, timelineRows, topForms, recent] = await Promise.all([
      this.submissionCounts(formIds, now),
      this.timelineRows(formIds, since(TIMELINE_DAYS - 1)),
      this.topForms(formIds),
      this.recentSubmissions(formIds),
    ]);

    const byId = new Map(forms.map((form) => [form.id, form]));

    return {
      totals: {
        forms: forms.length,
        publishedForms: forms.filter((f) => f.status === FormStatus.PUBLISHED).length,
        draftForms: forms.filter((f) => f.status === FormStatus.DRAFT).length,
        ...counts,
      },
      timeline: zeroFill(timelineRows, since(TIMELINE_DAYS - 1), now),
      topForms: topForms.map((row) => {
        const form = byId.get(row.formId);
        return {
          id: row.formId,
          title: form?.title ?? '',
          slug: form?.slug ?? '',
          status: form?.status ?? FormStatus.DRAFT,
          submissionCount: row.count,
          lastSubmissionAt: row.lastAt?.toISOString() ?? null,
        };
      }),
      recentSubmissions: recent.map((row) => ({
        id: row.id,
        formId: row.formId,
        formTitle: byId.get(row.formId)?.title ?? '',
        createdAt: row.createdAt.toISOString(),
      })),
      needsAttention: this.attention(forms, topForms),
    };
  }

  /**
   * Four counts in one round trip with FILTER, rather than four queries.
   * Every one is a range scan on idx_submissions_form_id_created_at_id.
   */
  private async submissionCounts(formIds: string[], now: Date) {
    const row = await this.submissionRepo
      .createQueryBuilder('submission')
      .select('COUNT(*)::int', 'total')
      .addSelect(
        `COUNT(*) FILTER (WHERE submission.created_at >= :last7)::int`,
        'last7',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE submission.created_at >= :prev7
                            AND submission.created_at <  :last7)::int`,
        'prev7',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE submission.created_at >= :last30)::int`,
        'last30',
      )
      .where('submission.form_id IN (:...formIds)', { formIds })
      .setParameters({
        last7: new Date(now.getTime() - 7 * DAY_MS),
        prev7: new Date(now.getTime() - 14 * DAY_MS),
        last30: new Date(now.getTime() - 30 * DAY_MS),
      })
      .getRawOne<{ total: number; last7: number; prev7: number; last30: number }>();

    return {
      submissions: row?.total ?? 0,
      submissionsLast7Days: row?.last7 ?? 0,
      submissionsPrevious7Days: row?.prev7 ?? 0,
      submissionsLast30Days: row?.last30 ?? 0,
    };
  }

  /**
   * One GROUP BY, served by idx_submissions_form_id_created_at_id.
   *
   * `AT TIME ZONE 'UTC'` is not optional: the column is timestamptz, so
   * without it the SERVER's timezone decides where a day starts, and your
   * buckets move when the container moves.
   */
  private timelineRows(formIds: string[], from: Date) {
    return this.submissionRepo
      .createQueryBuilder('submission')
      .select(
        `to_char(date_trunc('day', submission.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`,
        'bucket',
      )
      .addSelect('COUNT(*)::int', 'count')
      .where('submission.form_id IN (:...formIds)', { formIds })
      .andWhere('submission.created_at >= :from', { from })
      .groupBy('bucket')
      .orderBy('bucket', 'ASC')
      .getRawMany<{ bucket: string; count: number }>();
  }

  private topForms(formIds: string[]) {
    return this.submissionRepo
      .createQueryBuilder('submission')
      .select('submission.form_id', 'formId')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('MAX(submission.created_at)', 'lastAt')
      .where('submission.form_id IN (:...formIds)', { formIds })
      .groupBy('submission.form_id')
      .orderBy('count', 'DESC')
      // Tie-break, so two forms on the same count do not swap between calls.
      .addOrderBy('"lastAt"', 'DESC')
      .limit(TOP_FORMS)
      .getRawMany<FormCountRow>();
  }

  private recentSubmissions(formIds: string[]) {
    return this.submissionRepo.find({
      where: formIds.map((formId) => ({ formId })),
      // These three columns only — never `answers`, and never `schemaSnapshot`,
      // which is a full copy of the form on every row.
      select: { id: true, formId: true, createdAt: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: RECENT_SUBMISSIONS,
    });
  }

  /** Derived from forms already in memory — no extra queries. */
  private attention(forms: Form[], counts: FormCountRow[]): NeedsAttention {
    const withResponses = new Set(counts.map((row) => row.formId));

    return {
      publishedWithNoResponses: forms
        .filter((f) => f.status === FormStatus.PUBLISHED && !withResponses.has(f.id))
        .slice(0, ATTENTION_LIMIT)
        .map((f) => ({
          id: f.id, title: f.title, slug: f.slug,
          publishedAt: f.publishedAt?.toISOString() ?? null,
        })),

      draftsWithNoFields: forms
        .filter((f) => f.status === FormStatus.DRAFT && f.draftSchema.fields.length === 0)
        .slice(0, ATTENTION_LIMIT)
        .map((f) => ({ id: f.id, title: f.title, updatedAt: f.updatedAt.toISOString() })),

      editedSincePublished: forms
        .filter(
          (f) =>
            f.status === FormStatus.PUBLISHED &&
            f.publishedAt !== null &&
            f.updatedAt > f.publishedAt,
        )
        .slice(0, ATTENTION_LIMIT)
        .map((f) => ({
          id: f.id, title: f.title,
          draftRevision: f.draftRevision, publicationVersion: f.publicationVersion,
        })),
    };
  }

  /** A new account is not an error. Zeros and empty arrays, same shape. */
  private emptyOverview(now: Date): DashboardResponseDto {
    return {
      totals: {
        forms: 0, publishedForms: 0, draftForms: 0, submissions: 0,
        submissionsLast7Days: 0, submissionsPrevious7Days: 0, submissionsLast30Days: 0,
      },
      timeline: zeroFill([], new Date(now.getTime() - (TIMELINE_DAYS - 1) * DAY_MS), now),
      topForms: [],
      recentSubmissions: [],
      needsAttention: {
        publishedWithNoResponses: [], draftsWithNoFields: [], editedSincePublished: [],
      },
    };
  }
}
```

Two Postgres details that will bite you:

> **`COUNT(*)::int`** — Postgres returns `bigint`, which the `pg` driver hands back as a
> **string** to avoid precision loss. Without the cast, `count` is `"3"`, and the first
> arithmetic you do on it silently concatenates instead of adding.

> **`.addOrderBy('"lastAt"', 'DESC')`** — the inner quotes are required. Postgres folds an
> unquoted identifier to lowercase, so a camelCase raw alias fails to resolve in
> `ORDER BY` unless you quote it exactly as it was declared.

### Controller and module

```ts
// src/modules/dashboard/dashboard.controller.ts
import { Controller, Get } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { DashboardService } from './dashboard.service';
import type { DashboardResponseDto } from './dto/dashboard-response.dto';

/**
 * Scoped to the caller, like /users/me. With no id in the path there is no
 * ownership check to forget.
 */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  getOverview(@CurrentUser('sub') userId: string): Promise<DashboardResponseDto> {
    return this.dashboardService.getOverview(userId);
  }
}
```

```ts
// src/modules/dashboard/dashboard.module.ts
@Module({
  imports: [TypeOrmModule.forFeature([Form, Submission])],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
```

Register `DashboardModule` in `src/app.module.ts`. The global `JwtAuthGuard` covers it —
nothing here is `@Public()`.

---

## 5. `GET /forms/:formId/submissions/stats`

The contract is [`frontend-analytics.md`](./frontend-analytics.md) §6, lines 111–147,
implemented **verbatim**: `range`, `totals`, `timeline`, `versions`, `fields`. It is not
restated here — that document is the source of truth, and two copies drift.

### The route-ordering hazard

```ts
// src/modules/submissions/submissions.controller.ts
  @Get('export')       // already here
  @Get('stats')        // ADD HERE — above :submissionId
  @Get(':submissionId')
```

Declared below `:submissionId`, Nest matches `"stats"` as a submission id and `UuidParam`
rejects it with a 400. The file already carries this warning for `export` at lines 52–57.
**Do not reorder these methods.**

### The five rules that are easy to get wrong

Each maps to a test in step 6.

1. **Resolve every answer through its own row's `schemaSnapshot`** (`:15`). An option
   renamed after a republish must still count under the label the respondent actually saw.
   Never aggregate against the current draft.
2. **Every question has its own denominator** (`:16`). `eligible` is the number of
   responses whose snapshot contained that field. A question added in v2 divides by the v2
   count, not the form total.
3. **`versions[].publishedAt` is not in `forms`.** That column holds only the *latest*
   publish time. Read it from each submission's `schemaSnapshot.publishedAt`.
4. **`fields` in latest-snapshot order**, with fields that exist only in older snapshots
   appended and flagged. `recent` capped at 5.
5. **`completionRate`** = responses that answered every question, required *and* optional.

### Query shape — do not hydrate entities

```ts
const base = this.submissions.ownedSubmissionQuery(formId, userId);
this.submissions.applyDateRange(base, query);

// Pass 1 — cheap, one row per version.
const versions = await base.clone()
  .select('submission.publication_version', 'version')
  .addSelect('COUNT(*)::int', 'count')
  .groupBy('submission.publication_version')
  .getRawMany<{ version: number; count: number }>();

// Pass 2 — ONE snapshot per VERSION, not per row. This is the whole point.
const snapshots = new Map<number, PublishedSnapshot>();
for (const { version } of versions) {
  const row = await base.clone()
    .select('submission.schema_snapshot', 'snapshot')
    .andWhere('submission.publication_version = :version', { version })
    .limit(1)
    .getRawOne<{ snapshot: PublishedSnapshot }>();

  if (row) snapshots.set(version, row.snapshot);
}

// Pass 3 — the answers, projected. Never getMany().
const rows = await base.clone()
  .select([
    'submission.id',
    'submission.answers',
    'submission.publicationVersion',
    'submission.createdAt',
  ])
  .getMany();
```

A form with 10,000 responses otherwise means 10,000 deserialisations of an identical
schema. Fetching one snapshot per distinct version turns that into two or three.

**Guard the size.** `exportCsv` already refuses above `CSV_EXPORT_MAX_ROWS` (10,000) with
`ExportTooLargeError`. Apply the same ceiling here with a `getCount()` first and return a
`DomainException(ErrorCode.EXPORT_TOO_LARGE, 422, …)` telling the owner to narrow the date
range. A silent slow query is worse than an actionable refusal.

---

## 6. Tests

Both services are pure aggregation over injected repositories, so specs here **actually
run** — unlike the seven suites blocked by the Jest/ESM fault ([`PENDING.md`](./PENDING.md) §5).

| Spec | Covers |
|---|---|
| `time-bucket.helper.spec.ts` | No dependencies at all. Zero-fill produces exactly 30 ascending entries; a gap day is `0`, not missing; `pickBucketSize` boundaries at 90 and 365 days; a timestamp near UTC midnight does not shift bucket. |
| `dashboard.service.spec.ts` | Mocked repositories. An empty account returns zeros and empty arrays, not an error. `recentSubmissions` entries have **no `answers` key**. `editedSincePublished` excludes a form whose `publishedAt` is null. |
| `submission-stats.service.spec.ts` | The fixture `frontend-analytics.md:151` demands: responses spanning two publication versions, one question added in v2, one option renamed. Assert the renamed option counts under its **old** label for v1 rows, and that the v2-only question's `eligible` equals the v2 count. |

---

## Verify

```bash
API=localhost:3100/api/v1
A=$(curl -s -X POST $API/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@test.io","password":"correct-horse-battery"}' | jq -r .data.accessToken)

# 1. Requires authentication
curl -s -o /dev/null -w '%{http_code}\n' $API/dashboard
# expected: 401

# 2. Shape
curl -s $API/dashboard -H "authorization: Bearer $A" | jq '.data | keys'
# expected: ["needsAttention","recentSubmissions","timeline","topForms","totals"]

# 3. The timeline is DENSE — the check that catches a missing zero-fill
curl -s $API/dashboard -H "authorization: Bearer $A" | jq '.data.timeline | length'
# expected: 30

# 4. No answer content reaches the landing page
curl -s $API/dashboard -H "authorization: Bearer $A" \
  | jq '.data.recentSubmissions[0] | has("answers")'
# expected: false

# 5. topForms counts agree with the real list endpoint
ID=$(curl -s $API/dashboard -H "authorization: Bearer $A" | jq -r '.data.topForms[0].id')
curl -s "$API/forms/$ID/submissions" -H "authorization: Bearer $A" | jq '.meta.total'
# expected: equal to topForms[0].submissionCount

# 6. A second user sees only their own data
# expected: disjoint form ids; totals exclude the other account entirely

# 7. A brand-new account
# expected: 200 with zeros and empty arrays — not an error, not a 404

# 8. Per-form stats matches §6 key-for-key
curl -s "$API/forms/$ID/submissions/stats" -H "authorization: Bearer $A" | jq '.data | keys'
# expected: ["fields","range","timeline","totals","versions"]

# 9. THE snapshot test — rename an option, republish, then:
curl -s "$API/forms/$ID/submissions/stats" -H "authorization: Bearer $A" \
  | jq '.data.fields[] | select(.id=="fld_severity") | .options'
# expected: BOTH labels present, with v1 counts still under the OLD one

# 10. A question added in v2 divides by the v2 count
# expected: that field's `eligible` is less than totals.responses

# 11. The stats route did not shadow export
curl -s -o /dev/null -w '%{http_code}\n' \
  "$API/forms/$ID/submissions/export" -H "authorization: Bearer $A"
# expected: 200

# 12. Another user's form
# expected: 404, never 403
```

Steps **3** and **9** are the two worth actually running. A missing zero-fill produces a
chart that looks entirely plausible and is wrong. A stats query against the current draft
silently rewrites the history of every past response.

---

## If you skip this

`/forms` stays the de-facto home — a list with no numbers on it, and (because the list
endpoint returns no count) not even a response count per card. The Summary tab specified
in `frontend-analytics.md` stays permanently mocked, which means the two-version fixture
in `:151` is never exercised and the per-response snapshot design — the thing the entire
publication-version model exists to support — is never proven end to end.

---

## Explicitly out of scope

`frontend-analytics.md` §9 rules these out, and each needs a **backend change first**:

| Metric | Why not |
|---|---|
| Views, conversion rate, drop-off | Nothing records a form being opened |
| Time to complete | No start timestamp is stored |
| Per-question abandonment | Partial submissions are never stored |
| Device, browser, country | IP and user-agent storage is off by default (PRD §9) |
| Unique or returning respondents | Submissions are fully anonymous |
| Sentiment or AI summary of text answers | Out of MVP scope |

Also not possible today: **"forms created from template X"**. `FormsService.create`
deep-clones a template and deliberately keeps no reference to it — *"A template is copied,
never referenced"* (`template.entity.ts:27`). That would need a `source_template_id`
column on `forms`.

---

Previous: [20 — Architecture map](./20-architecture-map.md)
