import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { FORM_LIMITS, STABLE_ID_PATTERN } from '../../form-limits';

export abstract class BaseFieldDto {
  /**
   * PRD §6: "Field and option IDs are stable. Label changes do not change
   * IDs; duplicating a field creates new IDs."
   *
   * The pattern is restrictive because these IDs become CSV column headers
   * and JSONB object keys — and the key under which every answer is stored.
   */
  @IsString()
  @Matches(STABLE_ID_PATTERN, {
    message: 'Field ID must be 1–64 characters of letters, digits, _ or -',
  })
  id: string;

  /** PRD §6: labels 200 characters. */
  @IsString()
  @MaxLength(FORM_LIMITS.MAX_LABEL_LENGTH)
  label: string;

  /** PRD §6: help text 1,000 characters. */
  @IsOptional()
  @IsString()
  @MaxLength(FORM_LIMITS.MAX_HELP_TEXT_LENGTH)
  helpText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(FORM_LIMITS.MAX_LABEL_LENGTH)
  placeholder?: string;

  @IsBoolean()
  required: boolean;
}
