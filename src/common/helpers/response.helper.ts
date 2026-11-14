import type { ResponseOptions } from '../interfaces/api-response.interface';

// An explicit wrapper keeps ordinary objects with data/message fields intact.
export class ResponsePayload<T> {
  constructor(
    public readonly data: T,
    public readonly options: ResponseOptions = {},
  ) {}
}

export function apiResponse<T>(data: T, options: ResponseOptions = {}) {
  return new ResponsePayload(data, options);
}
