import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * POST /auth/reset-password.
 *
 * The token from the emailed link is the credential — there is no current
 * password here, which is what separates this from ChangePasswordDto.
 */
export class ResetPasswordDto {
  @IsString()
  @Length(10, 200)
  token: string;

  @IsString()
  @Length(12, 128)
  password: string;

  @IsString()
  @IsNotEmpty()
  confirmPassword: string;
}
