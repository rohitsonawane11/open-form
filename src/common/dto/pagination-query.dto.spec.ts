import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PaginationQueryDto,
} from './pagination-query.dto';
import type { SortDirection } from './pagination-query.dto';
import { paginate } from './paginated.helper';

const SORTABLE = ['updatedAt', 'createdAt', 'title'] as const;

/** A concrete subclass, since PaginationQueryDto is abstract. */
class TestQueryDto extends PaginationQueryDto {
  sort: (typeof SORTABLE)[number] = 'updatedAt';

  get orderBy(): Record<string, SortDirection> {
    return this.buildOrder(this.sort, SORTABLE, 'updatedAt');
  }
}

const parse = (query: Record<string, unknown>) =>
  plainToInstance(TestQueryDto, query);

describe('PaginationQueryDto', () => {
  it('defaults to page 1 at the PRD §5 page size', () => {
    const dto = parse({});

    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(DEFAULT_PAGE_SIZE);
    expect(dto.order).toBe('DESC');
  });

  it('computes skip and take from page and limit', () => {
    const dto = parse({ page: 3, limit: 25 });

    expect(dto.skip).toBe(50);
    expect(dto.take).toBe(25);
  });

  it('rejects a limit above the PRD §5 maximum', () => {
    const errors = validateSync(parse({ limit: MAX_PAGE_SIZE + 1 }));

    expect(errors.map((error) => error.property)).toContain('limit');
  });

  it.each([
    ['page', 0],
    ['page', -1],
    ['limit', 0],
  ])('rejects %s = %s', (property, value) => {
    const errors = validateSync(parse({ [property]: value }));

    expect(errors.map((error) => error.property)).toContain(property);
  });

  it('rejects an order outside ASC/DESC', () => {
    const errors = validateSync(parse({ order: 'SIDEWAYS' }));

    expect(errors.map((error) => error.property)).toContain('order');
  });

  describe('buildOrder', () => {
    it('always appends an id tie-break, so paging cannot drop or repeat rows', () => {
      expect(parse({}).orderBy).toEqual({ updatedAt: 'DESC', id: 'DESC' });
    });

    it('honours an allowlisted column and direction', () => {
      const dto = parse({ sort: 'title', order: 'ASC' });

      expect(dto.orderBy).toEqual({ title: 'ASC', id: 'ASC' });
    });

    it('falls back to the default for a column outside the allowlist', () => {
      // PRD §5: `sort` reaches an ORDER BY, so nothing a client sends may
      // widen the set. @IsIn rejects this at the boundary; buildOrder is the
      // second line of defence.
      const dto = parse({ sort: 'password' });

      expect(dto.orderBy).toEqual({ updatedAt: 'DESC', id: 'DESC' });
      expect(Object.keys(dto.orderBy)).not.toContain('password');
    });
  });
});

describe('paginate', () => {
  it('builds the envelope meta from the query and total', () => {
    const payload = paginate(['a', 'b'], 42, { page: 2, limit: 20 });

    expect(payload.data).toEqual(['a', 'b']);
    expect(payload.options.meta).toEqual({
      page: 2,
      limit: 20,
      total: 42,
      totalPages: 3,
    });
  });

  it('reports 0 pages for an empty result, not 1', () => {
    // "page 1 of 1" implies a page the client can fetch.
    expect(
      paginate([], 0, { page: 1, limit: 20 }).options.meta?.totalPages,
    ).toBe(0);
  });

  it('passes a custom message through', () => {
    expect(
      paginate([], 0, { page: 1, limit: 20 }, 'No forms yet').options.message,
    ).toBe('No forms yet');
  });
});
