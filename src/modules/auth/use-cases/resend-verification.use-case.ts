import { Injectable } from '@nestjs/common';

import { UsersService } from '../../users/users.service';
import { SendVerificationEmailUseCase } from './send-verification-email.use-case';

@Injectable()
export class ResendVerificationUseCase {
  constructor(
    private usersService: UsersService,
    private sendVerificationEmail: SendVerificationEmailUseCase,
  ) {}

  /**
   * The access token identifies the user, so no email is accepted in the body
   * — which keeps this off the account-enumeration surface entirely.
   */
  async execute(userId: string): Promise<void> {
    const user = await this.usersService.findOne(userId);

    // Not an error: the caller is authenticated and already knows its own
    // state, so there is nothing to report and a 200 keeps the UI simple.
    if (user.isEmailVerified) {
      return;
    }

    await this.sendVerificationEmail.execute(user);
  }
}
