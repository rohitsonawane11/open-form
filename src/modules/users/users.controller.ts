import { Body, Controller, Get, Patch } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UpdateUserDto } from './dto/update-user.dto';
import type { UserResponseDto } from './dto/user-response.dto';
import { UsersService } from './users.service';

/**
 * PRD §12's two user routes.
 *
 * Always `me`, never `/users/:id` — the only account a caller may read or
 * change is their own, and with no id in the path there is no ownership check
 * to forget.
 *
 * No VerifiedEmailGuard here, deliberately: PRD §4 says unverified users may
 * "sign in, inspect their account, resend verification and log out". Locking
 * them out of their own profile would leave them nowhere to go.
 */
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  me(@CurrentUser('sub') userId: string): Promise<UserResponseDto> {
    return this.usersService.getProfile(userId);
  }

  @Patch('me')
  updateMe(
    @CurrentUser('sub') userId: string,
    @Body() dto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    return this.usersService.updateProfile(userId, dto);
  }
}
