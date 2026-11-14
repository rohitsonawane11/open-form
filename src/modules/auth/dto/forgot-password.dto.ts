import { Transform } from 'class-transformer';
import { IsEmail, MaxLength } from 'class-validator';

/**
 * POST /auth/forgot-password.
 *
 * One field and nothing else: this is an unauthenticated endpoint anyone can
 * call, so it accepts the minimum the flow needs.
 */
export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(320)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email: string;
}
