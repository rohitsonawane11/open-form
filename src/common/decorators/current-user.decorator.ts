import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '../interfaces/auth-user.interface';

export const CurrentUser = createParamDecorator<keyof AuthUser | undefined>(
  (property, context: ExecutionContext) => {
    const request = context.switchToHttp().getRequest<{
      user?: AuthUser;
    }>();

    return property === undefined ? request.user : request.user?.[property];
  },
);
