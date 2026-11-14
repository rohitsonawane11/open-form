import { apiResponse } from '../helpers/response.helper';
import type { ResponsePayload } from '../helpers/response.helper';
import type { PaginationQueryDto } from './pagination-query.dto';

/**
 * Wraps a page of results in the standard envelope's `meta` block.
 *
 * Deliberately a helper over the existing `apiResponse` rather than doc 10's
 * `PaginatedDto`: that class carries `items`/`page`/`limit` in the BODY, which
 * is a different response contract from the `{success, message, meta, data}`
 * envelope this codebase actually returns (docs/api-responses.md). Two
 * pagination shapes on one API is worse than either.
 *
 * `totalPages` is 0 for an empty result, not 1 — "page 1 of 1" implies a page
 * the client can fetch.
 */
export function paginate<T>(
  items: T[],
  total: number,
  query: Pick<PaginationQueryDto, 'page' | 'limit'>,
  message?: string,
): ResponsePayload<T[]> {
  return apiResponse(items, {
    message,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  });
}
