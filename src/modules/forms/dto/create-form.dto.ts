import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

/**
 * POST /forms — PRD §11.
 *
 * Note what is NOT here: userId, ownerId, slug, status. PRD §3: never accept
 * userId from a form creation body. Ownership comes from the access token.
 */
export class CreateFormDto {
  /**
   * Optional ONLY because `templateId` can supply it — a template-created form
   * is named after its template unless the caller overrides it.
   *
   * "Required unless templateId is present" cannot be expressed with
   * independent decorators, so FormsService.create enforces it and raises the
   * same 422 + field error any other validation failure would.
   */
  @IsOptional()
  @IsString()
  @Length(1, 200)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /**
   * Start from a catalogue template instead of an empty canvas. The template's
   * schema and settings are COPIED; the new form keeps no link to it.
   */
  @IsOptional()
  @IsUUID('4')
  templateId?: string;
}
