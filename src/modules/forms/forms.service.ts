import { Injectable } from '@nestjs/common';

import { CreateFormDto } from './dto/create-form.dto';
import { PublishFormDto } from './dto/publish-form.dto';
import { QueryFormsDto } from './dto/query-forms.dto';
import { UpdateFormDto } from './dto/update-form.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Form, FormStatus } from './entities/form.entity';
import { DataSource, ILike, IsNull, Repository } from 'typeorm';
import type { FindOptionsWhere } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { generateFormSlug } from './form-slug';
import { FormResponseDto } from './dto/form-response.dto';
import { PublicFormDto } from './dto/public-form.dto';
import { FormMapper } from './mappers/form.mapper';
import { paginate } from '../../common/dto/paginated.helper';
import { TemplatesService } from '../templates/templates.service';
import {
  AnswerValidationError,
  DraftConflictError,
  NotFoundError,
} from '../../common/errors/domain.exception';
import {
  validateForPublication,
  validateFormSchema,
} from './form-schema.validator';
import type { PublishedSnapshot } from './types/form-schema.types';

/**
 * Method signatures for the PRD §12 routes.
 *
 * Every method takes `userId` as its own parameter rather than reading it from
 * anywhere ambient: PRD §3 requires ownership to be part of each query
 * predicate, and for update/delete part of the MUTATION predicate, not an
 * earlier lookup — so `affected === 0` covers both "no such form" and "not
 * yours", and the caller cannot tell which (both are 404).
 */
@Injectable()
export class FormsService {
  constructor(
    @InjectRepository(Form) private readonly formRepo: Repository<Form>,
    private readonly dataSource: DataSource,
    private readonly templatesService: TemplatesService,
  ) {}
  /**
   * POST /forms — ownership comes from the token, never the body.
   *
   * With a `templateId`, the form starts from a catalogue template instead of
   * an empty canvas. One endpoint rather than a second /forms/from-template:
   * the result is an ordinary draft form either way.
   */
  async create(userId: string, dto: CreateFormDto): Promise<FormResponseDto> {
    const template = dto.templateId
      ? await this.templatesService.getOrFail(dto.templateId)
      : null;

    // The DTO cannot express "required unless templateId is present", so the
    // rule lives here — raised as the same 422 + field error that any other
    // validation failure produces, rather than a bare 400.
    const title = dto.title ?? template?.title;
    if (!title) {
      throw new AnswerValidationError([
        {
          field: 'title',
          rule: 'required',
          message: 'A title is required unless a templateId is provided.',
        },
      ]);
    }

    const newForm = this.formRepo.create({
      createdBy: userId,
      updatedBy: userId,
      title,
      description: dto.description ?? template?.description ?? undefined,
      // PRD §7: server-generated, never accepted from the body.
      slug: generateFormSlug(title),
      // Deep copies, for the same reason publish() clones its snapshot: a
      // shared reference would let a later edit to the template mutate forms
      // already created from it. A template is a starting point, not a link.
      ...(template && {
        draftSchema: structuredClone(template.schema),
        draftSettings: structuredClone(template.settings),
      }),
    });

    // FormResponseDto, not the entity: the response must carry draftRevision
    // (the client echoes it back on the first autosave) and must not carry
    // anything later added to the entity.
    return FormMapper.toResponse(await this.formRepo.save(newForm));
  }

  /** GET /forms — scoped by user_id, with search, pagination, allowlisted sort. */
  async findAll(userId: string, query: QueryFormsDto) {
    const where: FindOptionsWhere<Form> = { createdBy: userId }; // PRD §3, always
    if (query.search) {
      // The % wrappers are part of the bound VALUE — TypeORM parameterizes it,
      // so the string never becomes SQL. A search for "'; DROP" matches literally.
      where.title = ILike(`%${query.search}%`);
    }

    const [items, total] = await this.formRepo.findAndCount({
      where,
      // Built by the DTO from its own allowlist, with the id tie-break that
      // stops two forms sharing a timestamp from swapping between pages.
      // This is the order the (created_by, updated_at, id) index serves.
      order: query.orderBy,
      skip: query.skip,
      take: query.take,
    });

    return paginate(FormMapper.toResponseList(items), total, query);
  }

  /** GET /forms/:formId — 404 when not found OR not owned. */
  async findOwned(formId: string, userId: string): Promise<FormResponseDto> {
    return FormMapper.toResponse(await this.getOwnedOrFail(formId, userId));
  }

  /**
   * PATCH /forms/:formId — ownership and draftRevision both live in the WHERE
   * clause, so one atomic statement enforces both. A stale revision is a 409,
   * not an overwrite.
   */
  async updateDraft(
    formId: string,
    userId: string,
    dto: UpdateFormDto,
  ): Promise<FormResponseDto> {
    // The DTO decorators have already checked every field in isolation; these
    // are the cross-field rules (doc 16) — duplicate ids, impossible ranges,
    // total size.
    if (dto.schema) {
      const errors = validateFormSchema(dto.schema);
      if (errors.length > 0) {
        throw new AnswerValidationError(errors);
      }
    }

    const patch: QueryDeepPartialEntity<Form> = {
      updatedBy: userId,
      // Bumped on every successful save, including a no-op one: the client has
      // to send the new value back, and that is what makes the next save's
      // predicate meaningful.
      draftRevision: () => 'draft_revision + 1',
    };

    // `!== undefined`, not truthiness — an empty title or a null description is
    // a value the owner chose, not an absent key.
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.description !== undefined) patch.description = dto.description;
    // Both JSONB columns are replaced wholesale, never merged: a per-key copy
    // would make a setting impossible to remove once set.
    if (dto.schema !== undefined) patch.draftSchema = dto.schema;
    if (dto.settings !== undefined) patch.draftSettings = dto.settings;

    const result = await this.formRepo.update(
      {
        id: formId,
        createdBy: userId, // ownership (PRD §3)
        draftRevision: dto.expectedDraftRevision, // concurrency (PRD §6)
        // repo.update does NOT apply the soft-delete scope, so without this a
        // deleted form stays writable.
        deletedAt: IsNull(),
      },
      patch,
    );

    if (result.affected === 0) {
      // Three predicates failed as one, so one scoped read says which. If the
      // form is visible to this user, the revision was stale; otherwise it is
      // not theirs or not there, and both of those are 404.
      const current = await this.getOwnedOrFail(formId, userId);
      throw new DraftConflictError(
        dto.expectedDraftRevision,
        current.draftRevision,
      );
    }

    return this.findOwned(formId, userId);
  }

  /**
   * DELETE /forms/:formId — soft delete, so the row (and its submissions)
   * survive an accidental click. Every read path filters on deletedAt, so the
   * form is gone as far as the API is concerned.
   */
  async remove(formId: string, userId: string): Promise<void> {
    // Ownership is in the predicate, not an earlier lookup, so affected === 0
    // covers "no such form", "not yours" and "already deleted" alike — all 404.
    const result = await this.formRepo.softDelete({
      id: formId,
      createdBy: userId,
      deletedAt: IsNull(),
    });

    if (result.affected === 0) throw new NotFoundError('Form not found');

    // softDelete only stamps deletedAt, so the audit column needs its own write.
    await this.formRepo.update({ id: formId }, { deletedBy: userId });
  }

  /**
   * POST /forms/:formId/publish — PRD §7: validate, snapshot, bump
   * publicationVersion.
   *
   * The whole thing runs in one transaction holding a row lock: publication
   * must not race a submission (PRD §8 — a submission checks the version it
   * was served against), and the read-validate-write sequence here is exactly
   * the window that race would use.
   */
  async publish(
    formId: string,
    userId: string,
    dto: PublishFormDto,
  ): Promise<FormResponseDto> {
    const published = await this.dataSource.transaction(async (manager) => {
      const form = await manager
        .createQueryBuilder(Form, 'form')
        .where(
          'form.id = :formId AND form.createdBy = :userId AND form.deletedAt IS NULL',
          { formId, userId },
        )
        .setLock('pessimistic_write')
        .getOne();

      if (!form) throw new NotFoundError('Form not found');

      // Same optimistic-concurrency rule as the autosave: publishing a
      // revision the client has not seen would ship edits they never reviewed.
      if (form.draftRevision !== dto.expectedDraftRevision) {
        throw new DraftConflictError(
          dto.expectedDraftRevision,
          form.draftRevision,
        );
      }

      const errors = validateForPublication(form);
      if (errors.length > 0) {
        // 422, not 400: the request itself is well-formed — it is the stored
        // draft that is not publishable yet.
        throw new AnswerValidationError(errors);
      }

      const publishedAt = new Date();
      const snapshot: PublishedSnapshot = {
        schemaVersion: 1,
        title: form.title,
        description: form.description,
        // Deep copy. A shared reference would let a later draft edit mutate
        // the published form — exactly the separation PRD §7 exists to draw.
        fields: structuredClone(form.draftSchema.fields),
        submitText: form.draftSettings.submitText ?? 'Submit',
        successMessage:
          form.draftSettings.successMessage ?? 'Thanks for your response.',
        publishedAt: publishedAt.toISOString(),
      };

      await manager.update(Form, form.id, {
        status: FormStatus.PUBLISHED,
        publishedSnapshot: snapshot,
        // PRD §7: never reset, not even by unpublish. A submission carrying a
        // stale version is rejected with 409, so the number has to keep
        // growing or an old client could match again after a republish.
        publicationVersion: form.publicationVersion + 1,
        publishedAt,
        updatedBy: userId,
      });

      return manager.findOneByOrFail(Form, { id: form.id });
    });

    return FormMapper.toResponse(published);
  }

  /**
   * POST /forms/:formId/unpublish — PRD §7: "Unpublish disables public access
   * immediately."
   *
   * One UPDATE carrying ownership, so PRD §3's rule holds here too: a form
   * that is not yours and a form that does not exist are the same 404.
   *
   * No explicit lock is needed. doc 17's submit() holds a `pessimistic_write`
   * on this row for the length of its transaction, and Postgres makes a
   * conflicting UPDATE wait for it — so this cannot land midway through a
   * submission being accepted.
   *
   * Unpublishing an already-draft form is a successful no-op rather than an
   * error: the caller asked for "not public", and it is not public.
   */
  async unpublish(formId: string, userId: string): Promise<FormResponseDto> {
    const result = await this.formRepo.update(
      {
        id: formId,
        createdBy: userId, // PRD §3
        // repo.update does not apply the soft-delete scope on its own.
        deletedAt: IsNull(),
      },
      {
        status: FormStatus.DRAFT,
        // Cleared, not kept. PRD §8: "Unknown, unpublished or deleted forms
        // return generic not found" — and getPublishedForm 404s on a null
        // snapshot, so this is what actually closes the public page.
        publishedSnapshot: null,
        publishedAt: null,
        updatedBy: userId,
        // publicationVersion is deliberately NOT reset. Republishing must
        // produce a higher number: reset it and a respondent holding a page
        // rendered at version 3 could, after an unpublish/republish cycle,
        // submit successfully against a different form definition that
        // happens to be numbered 3 again.
      },
    );

    if (result.affected === 0) throw new NotFoundError('Form not found');

    return this.findOwned(formId, userId);
  }

  /**
   * GET /public/forms/:slug — the anonymous renderer read. No userId: this is
   * the one query in the module that is not scoped to an owner, which is why
   * it returns a hand-built DTO instead of the entity.
   */
  async getPublishedForm(slug: string): Promise<PublicFormDto> {
    const form = await this.formRepo.findOne({
      // findOne excludes soft-deleted rows, so a removed form stops serving
      // its public page even though the snapshot is still in the column.
      where: { slug, status: FormStatus.PUBLISHED },
    });

    // PRD §8: "Unknown, unpublished or deleted forms return generic not
    // found." One message for all three — anything more specific confirms
    // that a form exists at this slug.
    if (!form?.publishedSnapshot) throw new NotFoundError('Form not found');

    return FormMapper.toPublic(form, form.publishedSnapshot);
  }

  /**
   * The one place a form is loaded by id. Ownership is part of the predicate,
   * so "someone else's form" and "no such form" are indistinguishable to the
   * caller — both 404 (PRD §3). findOne also excludes soft-deleted rows.
   */
  private async getOwnedOrFail(formId: string, userId: string): Promise<Form> {
    const form = await this.formRepo.findOne({
      where: { id: formId, createdBy: userId },
    });
    if (!form) throw new NotFoundError('Form not found');
    return form;
  }
}
