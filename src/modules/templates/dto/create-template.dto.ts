import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { FormSchemaDto } from '../../forms/dto/form-schema.dto';
import { FormSettingsDto } from '../../forms/dto/form-settings.dto';
import { TemplateCategory } from '../entities/template.entity';

/** POST /templates */
export class CreateTemplateDto {
  @IsString()
  @Length(1, 200)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsEnum(TemplateCategory)
  category?: TemplateCategory;

  /**
   * Reuses the form schema DTO, so a template's fields are validated by
   * exactly the rules a form's fields are — including the discriminated
   * field types and the PRD §6 limits.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => FormSchemaDto)
  schema?: FormSchemaDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => FormSettingsDto)
  settings?: FormSettingsDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;
}
