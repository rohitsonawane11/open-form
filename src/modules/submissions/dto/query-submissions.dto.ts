import { IsDateString, IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import type { SortDirection } from '../../../common/dto/pagination-query.dto';

/**
 * PRD §9 orders responses by submitted time and nothing else, so the
 * allowlist has exactly one entry. It still goes through buildOrder for the
 * id tie-break, which is what keeps paging stable when two submissions share
 * a timestamp.
 */
const SORTABLE = ['createdAt'] as const;
type SubmissionSortColumn = (typeof SORTABLE)[number];

/**
 * GET /forms/:formId/submissions and .../export — PRD §9: pagination,
 * submitted-time ordering and UTC date filters.
 */
export class QuerySubmissionsDto extends PaginationQueryDto {
  /** Inclusive, UTC. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Inclusive, UTC. */
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(SORTABLE)
  sort: SubmissionSortColumn = 'createdAt';

  get orderBy(): Record<string, SortDirection> {
    return this.buildOrder(this.sort, SORTABLE, 'createdAt');
  }
}
