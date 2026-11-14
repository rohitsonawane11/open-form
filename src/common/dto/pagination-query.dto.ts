import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

/** PRD §5: "Default page size 20, maximum 100." */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export type SortDirection = 'ASC' | 'DESC';

/**
 * The pagination half of every list query.
 *
 * Extended rather than copied, because the three rules below were previously
 * duplicated in each query DTO — and a cap that exists in two places is a cap
 * that eventually exists in one.
 */
export abstract class PaginationQueryDto {
  /** 1-based. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit: number = DEFAULT_PAGE_SIZE;

  @IsOptional()
  @IsIn(['ASC', 'DESC'])
  order: SortDirection = 'DESC';

  get skip(): number {
    return (this.page - 1) * this.limit;
  }

  get take(): number {
    return this.limit;
  }

  /**
   * The ORDER BY for this query, restricted to columns the subclass allows.
   *
   * PRD §5 requires "safe allowlisted sorting": `sort` is interpolated into an
   * ORDER BY, so nothing a client sends may widen the set. An unrecognised
   * value silently falls back rather than erroring — the @IsIn decorator on
   * the subclass has already rejected it at the boundary, so reaching here
   * with a bad value means a programming error, not a hostile request.
   *
   * The id tie-break is not cosmetic: without it two rows sharing a sort value
   * can appear on two pages, or on none.
   */
  protected buildOrder<T extends string>(
    requested: string | undefined,
    allowed: readonly T[],
    fallback: T,
  ): Record<string, SortDirection> {
    const column = allowed.includes(requested as T)
      ? (requested as T)
      : fallback;

    return { [column]: this.order, id: this.order };
  }
}
