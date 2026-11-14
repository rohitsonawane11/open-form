import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { FORM_LIMITS, STABLE_ID_PATTERN } from '../../form-limits';
import { BaseFieldDto } from './base-field.dto';

export class FieldOptionDto {
  /** PRD §6: option IDs are stable, like field IDs. Answers store this id. */
  @IsString()
  @Matches(STABLE_ID_PATTERN, {
    message: 'Option ID must be 1–64 characters of letters, digits, _ or -',
  })
  id: string;

  @IsString()
  @MaxLength(FORM_LIMITS.MAX_LABEL_LENGTH)
  label: string;
}

/** Pick exactly one option. */
export class MultipleChoiceFieldDto extends BaseFieldDto {
  @Equals('multiple_choice')
  type: 'multiple_choice';

  /** PRD §6: 50 options per choice field, and at least one to be publishable. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FORM_LIMITS.MAX_OPTIONS)
  @ValidateNested({ each: true })
  @Type(() => FieldOptionDto)
  options: FieldOptionDto[];
}

export class CheckboxSelectionValidationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minSelections?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxSelections?: number;
}

/** Pick any number of options. */
export class CheckboxFieldDto extends BaseFieldDto {
  @Equals('checkbox')
  type: 'checkbox';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FORM_LIMITS.MAX_OPTIONS)
  @ValidateNested({ each: true })
  @Type(() => FieldOptionDto)
  options: FieldOptionDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => CheckboxSelectionValidationDto)
  validation?: CheckboxSelectionValidationDto;
}
