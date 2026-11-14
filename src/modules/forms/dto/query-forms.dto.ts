import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import type { SortDirection } from '../../../common/dto/pagination-query.dto';

/** PRD §5: "safe allowlisted sorting". */
const SORTABLE = ['updatedAt', 'createdAt', 'title'] as const;
type FormSortColumn = (typeof SORTABLE)[number];

/**
 * GET /forms — PRD §5: title search, pagination, allowlisted sorting.
 *
 * `page`, `limit` and `order` come from PaginationQueryDto. `sort` is an
 * allowlist rather than a free string because it is interpolated into the
 * ORDER BY clause, so every value a client may choose is enumerated here.
 */
export class QueryFormsDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  /** PRD §5: default order updated descending, then ID. */
  @IsOptional()
  @IsIn(SORTABLE)
  sort: FormSortColumn = 'updatedAt';

  get orderBy(): Record<string, SortDirection> {
    return this.buildOrder(this.sort, SORTABLE, 'updatedAt');
  }
}
