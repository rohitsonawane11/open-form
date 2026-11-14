import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * POST /auth/change-password.
 *
 * No `@Transform` trim anywhere: a leading or trailing space is a legitimate
 * part of a password, and silently stripping it would lock someone out.
 */
export class ChangePasswordDto {
  /**
   * Deliberately not length-validated — a password set before the current
   * 12-character rule must still be enterable to change it.
   */
  @IsString()
  @IsNotEmpty()
  currentPassword: string;

  @IsString()
  @Length(12, 128)
  newPassword: string;

  @IsString()
  @IsNotEmpty()
  confirmNewPassword: string;
}
