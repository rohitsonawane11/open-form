export interface ResponseMeta {
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
  [key: string]: unknown;
}

export interface ApiResponse<T> {
  success: boolean;
  message: string;
  meta: ResponseMeta;
  data: T | null;
}

export interface ResponseOptions {
  message?: string;
  meta?: ResponseMeta;
}
