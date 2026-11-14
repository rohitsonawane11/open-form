import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import type { SelectQueryBuilder } from 'typeorm';
import { DataSource, Repository } from 'typeorm';

import { paginate } from '../../common';
import {
  AnswerValidationError,
  ExportTooLargeError,
  FormChangedError,
  FormRateLimitedError,
  IdempotencyConflictError,
  NotFoundError,
} from '../../common/errors/domain.exception';
import { Form, FormStatus } from '../forms/entities/form.entity';
import { FormsService } from '../forms/forms.service';
import { AnswerValidatorService } from './answer-validator.service';
import {
  CSV_EXPORT_MAX_ROWS,
  CsvExportService,
  sanitizeFilename,
} from './csv-export.service';
import { CreateSubmissionDto } from './dto/create-submission.dto';
import { FormCeilingService } from './form-ceiling.service';
import { QuerySubmissionsDto } from './dto/query-submissions.dto';
import type {
  SubmissionReceiptDto,
  SubmissionResponseDto,
} from './dto/submission-response.dto';
import { SubmissionIdempotency } from './entities/submission-idempotency.entity';
import { Submission } from './entities/submission.entity';

/** PRD §8: "Idempotency-Key scoped to form for 24 hours." */
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * PRD §8/§9 — the submission lifecycle.
 *
 * Every owner method takes `userId` and puts it in the query itself. PRD §3:
 * ownership belongs in the predicate, not in an earlier lookup, and a
 * submission id that belongs to another form is a 404 like any other miss.
 */
@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    @InjectRepository(Submission)
    private readonly submissionRepo: Repository<Submission>,
    private readonly dataSource: DataSource,
    private readonly formsService: FormsService,
    private readonly validator: AnswerValidatorService,
    private readonly csv: CsvExportService,
    private readonly ceiling: FormCeilingService,
  ) {}

  /**
   * PRD §8, in this order:
   *   1. lock the form row, THEN check publication state
   *   2. honeypot match → store nothing, return a success-shaped receipt
   *   3. idempotency → replay the original receipt, or 409 on a changed payload
   *   4. publicationVersion mismatch → 409 FORM_CHANGED
   *   5. validate answers against the published snapshot → 422 field errors
   *   6. insert the row with its own copy of the snapshot
   *
   * Two orderings here are load-bearing:
   *
   *   - **Publication state is checked after the lock.** Checking first would
   *     leave a window for an unpublish to commit between the check and the
   *     insert — exactly the race PRD §8 forbids.
   *   - **Idempotency is checked before the version check.** A client retrying
   *     a request that already succeeded gets the original receipt even if a
   *     republish happened meanwhile; the submission was accepted under the
   *     old version and the retry is not a new submission.
   */
  submit(
    slug: string,
    dto: CreateSubmissionDto,
    idempotencyKey?: string,
  ): Promise<SubmissionReceiptDto> {
    return this.dataSource.transaction(async (manager) => {
      // Doc 15's publish() takes the same pessimistic_write lock, so a publish
      // and a submission serialise: whichever arrives first completes, and the
      // second sees the other's committed state.
      const form = await manager
        .createQueryBuilder(Form, 'form')
        .where('form.slug = :slug AND form.deletedAt IS NULL', { slug })
        .setLock('pessimistic_write')
        .getOne();

      // PRD §8: "Unknown, unpublished or deleted forms return generic not
      // found." One message for all three — anything more specific confirms a
      // form exists at this slug.
      if (
        !form ||
        form.status !== FormStatus.PUBLISHED ||
        !form.publishedSnapshot
      ) {
        throw new NotFoundError('Form not found');
      }

      const snapshot = form.publishedSnapshot;

      // PRD §8: a honeypot match produces "no stored response and a generic
      // success-like reply". An error would tell the bot it was detected; this
      // teaches it nothing. The value itself is never logged.
      if (dto.honeypot !== undefined && dto.honeypot.trim().length > 0) {
        this.logger.warn(
          `submission.honeypot: discarded a submission for form ${form.id}`,
        );
        return {
          id: randomUUID(),
          submittedAt: new Date().toISOString(),
          successMessage: snapshot.successMessage,
        };
      }

      // PRD §8: the form-wide ceiling, on top of the per-IP throttle applied
      // at the edge. This is the one that sees a distributed flood — a
      // thousand addresses sending nine each never trips a ten-per-IP limit.
      //
      // Checked after the honeypot so bot traffic cannot consume a real
      // respondent's budget, and before any write so a flood costs no inserts.
      if (!this.ceiling.consume(form.id)) {
        throw new FormRateLimitedError();
      }

      const payloadHash = this.hashPayload(dto);
      const keyHash = idempotencyKey
        ? this.hashToken(idempotencyKey)
        : undefined;

      if (keyHash) {
        const existing = await manager.findOne(SubmissionIdempotency, {
          where: { formId: form.id, keyHash },
          relations: { submission: true },
        });

        if (existing && existing.expiresAt > new Date()) {
          // "same key/payload returns previous success"
          if (existing.payloadHash === payloadHash && existing.submission) {
            return {
              id: existing.submission.id,
              submittedAt: existing.submission.createdAt.toISOString(),
              successMessage: snapshot.successMessage,
            };
          }

          // "changed payload returns 409"
          throw new IdempotencyConflictError();
        }
      }

      if (dto.publicationVersion !== form.publicationVersion) {
        // PRD §8: the client preserves the respondent's input and prompts a
        // reload, so the current version has to be in the message.
        throw new FormChangedError(form.publicationVersion);
      }

      const outcome = this.validator.validate(snapshot.fields, dto.answers);

      if (!outcome.valid) {
        // 422, not 400: the request is well-formed; the answers are not valid
        // for this form.
        throw new AnswerValidationError(outcome.errors);
      }

      // PRD §8: "Store the exact validated snapshot with the response." §7:
      // this is what keeps the row readable after a republish. A deep copy,
      // because sharing the reference would let a later publish mutate it.
      const submission = await manager.save(
        manager.create(Submission, {
          formId: form.id,
          answers: outcome.answers,
          schemaSnapshot: structuredClone(snapshot),
          publicationVersion: form.publicationVersion,
        }),
      );

      if (keyHash) {
        await manager.save(
          manager.create(SubmissionIdempotency, {
            formId: form.id,
            keyHash,
            payloadHash,
            submissionId: submission.id,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          }),
        );
      }

      // PRD §8: the id is a receipt, not a key — reading this submission back
      // still requires ownership of the parent form.
      return {
        id: submission.id,
        submittedAt: submission.createdAt.toISOString(),
        successMessage: snapshot.successMessage,
      };
    });
  }

  /** PRD §9: paginated, created_at ordered, UTC date filtered, owner scoped. */
  async findAll(formId: string, userId: string, query: QuerySubmissionsDto) {
    // Confirms the form exists and is owned, so an empty list for someone
    // else's form is a 404 rather than a misleading empty page.
    await this.formsService.findOwned(formId, userId);

    const qb = this.ownedSubmissionQuery(formId, userId);
    this.applyDateRange(qb, query);

    // Built by the DTO from its own allowlist — the only reason these are
    // safe to interpolate into an ORDER BY. The id tie-break stops two rows
    // sharing a timestamp from swapping between pages.
    for (const [column, direction] of Object.entries(query.orderBy)) {
      qb.addOrderBy(`submission.${column}`, direction);
    }

    qb.skip(query.skip).take(query.take);

    const [items, total] = await qb.getManyAndCount();

    return paginate(
      items.map((item) => this.toResponse(item)),
      total,
      query,
    );
  }

  /**
   * PRD §9: the detail view renders from the stored snapshot, so this returns
   * `schemaSnapshot` alongside the answers rather than expecting the client to
   * resolve option ids against the form's current schema.
   */
  async findOwned(
    formId: string,
    submissionId: string,
    userId: string,
  ): Promise<SubmissionResponseDto> {
    const submission = await this.ownedSubmissionQuery(formId, userId)
      .andWhere('submission.id = :submissionId', { submissionId })
      .getOne();

    // PRD §3: a real submission id belonging to another user's form — or to a
    // different form of this user — is a 404 either way.
    if (!submission) throw new NotFoundError('Response not found');

    return this.toResponse(submission);
  }

  /**
   * PRD §9: permanent, and it decreases the response count. The idempotency
   * row referencing it is removed by ON DELETE CASCADE in the same statement,
   * so a retried key cannot replay a response the owner removed.
   */
  async remove(
    formId: string,
    submissionId: string,
    userId: string,
  ): Promise<void> {
    // Ownership lives in the DELETE predicate itself via a subquery on forms —
    // PRD §3: "not only an earlier lookup".
    const result = await this.submissionRepo
      .createQueryBuilder()
      .delete()
      .from(Submission)
      .where('id = :submissionId', { submissionId })
      .andWhere('form_id = :formId', { formId })
      .andWhere(
        'form_id IN (SELECT id FROM forms WHERE id = :formId AND created_by = :userId AND deleted_at IS NULL)',
        { formId, userId },
      )
      .execute();

    if (result.affected === 0) {
      throw new NotFoundError('Response not found');
    }
  }

  /**
   * PRD §9: streamed, owner/form/date scoped, capped at 10,000 responses with
   * an actionable error above that — never a silent truncation.
   */
  async exportCsv(
    formId: string,
    userId: string,
    query: QuerySubmissionsDto,
  ): Promise<StreamableFile> {
    const form = await this.formsService.findOwned(formId, userId);

    const qb = this.ownedSubmissionQuery(formId, userId);
    this.applyDateRange(qb, query);

    const total = await qb.getCount();

    if (total > CSV_EXPORT_MAX_ROWS) {
      // "Actionable": the message says what to do, not just that it failed.
      throw new ExportTooLargeError(total, CSV_EXPORT_MAX_ROWS);
    }

    const submissions = await qb
      .orderBy('submission.createdAt', 'ASC')
      .addOrderBy('submission.id', 'ASC')
      .getMany();

    return new StreamableFile(this.csv.stream(submissions), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${sanitizeFilename(form.title)}.csv"`,
    });
  }

  /**
   * The one place an owner's submissions are loaded. Joining through the form
   * puts ownership AND the parent/child relationship in the same predicate, so
   * a submission id from another user's form simply does not match.
   */
  private ownedSubmissionQuery(
    formId: string,
    userId: string,
  ): SelectQueryBuilder<Submission> {
    return (
      this.submissionRepo
        .createQueryBuilder('submission')
        .innerJoin('submission.form', 'form')
        .where('submission.formId = :formId', { formId })
        .andWhere('form.createdBy = :userId', { userId })
        // A soft-deleted form stops serving its responses too.
        .andWhere('form.deletedAt IS NULL')
    );
  }

  private applyDateRange(
    qb: SelectQueryBuilder<Submission>,
    query: QuerySubmissionsDto,
  ): void {
    // PRD §9: "UTC date filters", inclusive at both ends.
    if (query.from) {
      qb.andWhere('submission.createdAt >= :from', { from: query.from });
    }
    if (query.to) {
      qb.andWhere('submission.createdAt <= :to', { to: query.to });
    }
  }

  private toResponse(submission: Submission): SubmissionResponseDto {
    return {
      id: submission.id,
      formId: submission.formId,
      answers: submission.answers,
      schemaSnapshot: submission.schemaSnapshot,
      publicationVersion: submission.publicationVersion,
      createdAt: submission.createdAt.toISOString(),
    };
  }

  /** SHA-256. PRD §11: the raw Idempotency-Key is never stored or logged. */
  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Stable across key ordering, so a client that re-serialises the same body
   * on retry still produces a matching hash.
   */
  private hashPayload(dto: CreateSubmissionDto): string {
    const canonical = JSON.stringify({
      publicationVersion: dto.publicationVersion,
      answers: sortKeysDeep(dto.answers),
    });

    return createHash('sha256').update(canonical).digest('hex');
  }
}

/** Recursively orders object keys so JSON.stringify is deterministic. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);

  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortKeysDeep(source[key]);
    }
    return sorted;
  }

  return value;
}
