import { Type } from 'class-transformer';
import {
  Equals,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { FORM_LIMITS } from '../../form-limits';
import { BaseFieldDto } from './base-field.dto';

export class LengthValidationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(FORM_LIMITS.MAX_ANSWER_LENGTH)
  minLength?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FORM_LIMITS.MAX_ANSWER_LENGTH)
  maxLength?: number;
}

export class TextFieldDto extends BaseFieldDto {
  @Equals('text')
  type: 'text';

  @IsOptional()
  @ValidateNested()
  @Type(() => LengthValidationDto)
  validation?: LengthValidationDto;
}

export class TextareaFieldDto extends BaseFieldDto {
  @Equals('textarea')
  type: 'textarea';

  @IsOptional()
  @ValidateNested()
  @Type(() => LengthValidationDto)
  validation?: LengthValidationDto;
}

export class EmailFieldDto extends BaseFieldDto {
  @Equals('email')
  type: 'email';

  /** PRD §6: email fields take a max length but no min. */
  @IsOptional()
  @ValidateNested()
  @Type(() => LengthValidationDto)
  validation?: Pick<LengthValidationDto, 'maxLength'>;
}
