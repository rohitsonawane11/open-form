import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** PRD §7: the settings that publishing snapshots alongside the fields. */
export class FormSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  submitText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  successMessage?: string;
}
