import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import type { SortDirection } from '../../../common/dto/pagination-query.dto';
import { TemplateCategory } from '../entities/template.entity';

/** Allowlisted because `sort` is interpolated into an ORDER BY. */
const SORTABLE = ['sortOrder', 'title', 'createdAt'] as const;
type TemplateSortColumn = (typeof SORTABLE)[number];

export class QueryTemplatesDto extends PaginationQueryDto {
  /**
   * Ascending by default, unlike every other list in the API.
   *
   * `sortOrder` exists so a curator can control the order templates appear in
   * the gallery; inheriting the DESC default would display that curation
   * backwards.
   */
  @IsOptional()
  @IsIn(['ASC', 'DESC'])
  override order: SortDirection = 'ASC';

  @IsOptional()
  @IsIn(Object.values(TemplateCategory))
  category?: TemplateCategory;

  @IsOptional()
  @IsIn(SORTABLE)
  sort: TemplateSortColumn = 'sortOrder';

  get orderBy(): Record<string, SortDirection> {
    return this.buildOrder(this.sort, SORTABLE, 'sortOrder');
  }
}
