import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';

/**
 * PATCH /users/me — PRD §5: "Profile supports current account retrieval and
 * display-name update."
 *
 * Name only. Email changes and account deletion are deferred (PRD §5), and
 * password is deliberately absent: changing one belongs behind a
 * current-password check, not a profile patch.
 */
export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @Length(1, 50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  firstName?: string;

  @IsOptional()
  @IsString()
  @Length(1, 50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  lastName?: string;
}
