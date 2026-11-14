import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { FindOptionsWhere } from 'typeorm';

import { paginate } from '../../common/dto/paginated.helper';
import {
  AnswerValidationError,
  NotFoundError,
} from '../../common/errors/domain.exception';
import { validateFormSchema } from '../forms/form-schema.validator';
import { CreateTemplateDto } from './dto/create-template.dto';
import { QueryTemplatesDto } from './dto/query-templates.dto';
import type { TemplateResponseDto } from './dto/template-response.dto';
import { UpdateTemplateDto } from './dto/update-template.dto';
import { Template, TemplateCategory } from './entities/template.entity';
import { TemplateMapper } from './mappers/template.mapper';
import { EMPTY_FORM_SCHEMA } from '../forms/types/form-schema.types';

/**
 * CRUD over the template catalogue.
 *
 * NOTE: templates have no owner column, so this is a single shared catalogue —
 * any authenticated user can edit or delete a template every other user sees.
 * There is no role concept in the system to scope writes with (PRD §3 rules
 * out RBAC). If that matters, the options are an `is_admin` flag on users or a
 * `created_by` column making templates per-user.
 */
@Injectable()
export class TemplatesService {
  constructor(
    @InjectRepository(Template)
    private readonly templateRepo: Repository<Template>,
  ) {}

  /** POST /templates */
  async create(dto: CreateTemplateDto): Promise<TemplateResponseDto> {
    this.assertSchemaValid(dto);

    const template = this.templateRepo.create({
      title: dto.title,
      description: dto.description ?? null,
      category: dto.category ?? TemplateCategory.OTHER,
      schema: dto.schema ?? EMPTY_FORM_SCHEMA,
      settings: dto.settings ?? {},
      sortOrder: dto.sortOrder ?? 0,
    });

    return TemplateMapper.toResponse(await this.templateRepo.save(template));
  }

  /** GET /templates — paginated, optionally filtered by category. */
  async findAll(query: QueryTemplatesDto) {
    const where: FindOptionsWhere<Template> = {};
    if (query.category) where.category = query.category;

    const [items, total] = await this.templateRepo.findAndCount({
      where,
      // `sort` is an @IsIn allowlist, which is the only reason it is safe as a
      // column name; buildOrder adds the id tie-break that keeps paging stable.
      order: query.orderBy,
      skip: query.skip,
      take: query.take,
    });

    return paginate(TemplateMapper.toResponseList(items), total, query);
  }

  /** GET /templates/:templateId */
  async findOne(templateId: string): Promise<TemplateResponseDto> {
    return TemplateMapper.toResponse(await this.getOrFail(templateId));
  }

  /** PATCH /templates/:templateId */
  async update(
    templateId: string,
    dto: UpdateTemplateDto,
  ): Promise<TemplateResponseDto> {
    this.assertSchemaValid(dto);

    const template = await this.getOrFail(templateId);

    // `!== undefined`, not truthiness — an empty description or sortOrder 0 is
    // a value the caller chose, not an absent key.
    if (dto.title !== undefined) template.title = dto.title;
    if (dto.description !== undefined) template.description = dto.description;
    if (dto.category !== undefined) template.category = dto.category;
    // Replaced wholesale, never merged: a per-key copy would make a field
    // impossible to remove once set.
    if (dto.schema !== undefined) template.schema = dto.schema;
    if (dto.settings !== undefined) template.settings = dto.settings;
    if (dto.sortOrder !== undefined) template.sortOrder = dto.sortOrder;

    return TemplateMapper.toResponse(await this.templateRepo.save(template));
  }

  /** DELETE /templates/:templateId — soft delete, like forms. */
  async remove(templateId: string): Promise<void> {
    const result = await this.templateRepo.softDelete({ id: templateId });

    if (result.affected === 0) throw new NotFoundError('Template not found');
  }

  /**
   * The entity itself, for FormsService to clone from. Separate from
   * `findOne` so the response DTO stays the only thing the HTTP layer sees.
   */
  async getOrFail(templateId: string): Promise<Template> {
    // findOneBy excludes soft-deleted rows, so a retired template is gone as
    // far as both the gallery and form creation are concerned.
    const template = await this.templateRepo.findOneBy({ id: templateId });

    if (!template) throw new NotFoundError('Template not found');

    return template;
  }

  /**
   * The cross-field rules the decorators cannot express — duplicate field ids,
   * impossible ranges, total size. Same validator the forms module uses, so a
   * template cannot contain a schema a form would reject.
   */
  private assertSchemaValid(dto: CreateTemplateDto | UpdateTemplateDto): void {
    if (!dto.schema) return;

    const errors = validateFormSchema(dto.schema);
    if (errors.length > 0) throw new AnswerValidationError(errors);
  }
}
