import { ConflictException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import type { PostgresError } from '../types/postgres-error.type';

const uniqueConstraintMessages = new Map<string, string>([
  ['uq_users_normalized_email', 'Email is already registered'],
]);

export function handleUniqueConstraintError(error: unknown): never {
  console.log({ error });
  if (error instanceof QueryFailedError) {
    const dbError = error.driverError as PostgresError;

    if (dbError.code === '23505' && dbError.constraint) {
      const message = uniqueConstraintMessages.get(dbError.constraint);

      if (message !== undefined) {
        throw new ConflictException(message);
      }
    }
  }

  throw error;
}
