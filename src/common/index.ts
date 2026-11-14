/**
 * Barrel for the shared layer.
 *
 * Only things genuinely reused across modules belong here — importing from
 * `common` should never be how one feature module reaches into another.
 */
export * from './decorators/current-user.decorator';
export * from './decorators/public.decorator';
export * from './decorators/skip-envelope.decorator';
export * from './dto/pagination-query.dto';
export * from './dto/paginated.helper';
export * from './helpers/database-error.helper';
export * from './helpers/password.helper';
export * from './helpers/response.helper';
export * from './helpers/token.helper';
export * from './interfaces/api-response.interface';
export * from './interfaces/auth-user.interface';
export * from './interfaces/field-error.interface';
export * from './pipes/parse-uuid.pipe';
export * from './pipes/validation.options';
