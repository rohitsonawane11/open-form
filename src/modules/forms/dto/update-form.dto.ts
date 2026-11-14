import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { FormSchemaDto } from './form-schema.dto';
import { FormSettingsDto } from './form-settings.dto';

/**
 * PATCH /forms/:formId — PRD §11.
 *
 * Deliberately NOT a PartialType: expectedDraftRevision is required. PRD §6:
 * "Include expectedDraftRevision; stale writes return 409 rather than
 * overwrite edits from another tab." An autosave without it would silently
 * win every race, which is the behaviour this field exists to prevent.
 */
export class UpdateFormDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedDraftRevision: number;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** The field list. Replaces draftSchema wholesale — this is not a patch. */
  @IsOptional()
  @ValidateNested()
  @Type(() => FormSchemaDto)
  schema?: FormSchemaDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => FormSettingsDto)
  settings?: FormSettingsDto;
}
