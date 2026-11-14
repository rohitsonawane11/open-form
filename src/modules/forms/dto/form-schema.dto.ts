import { Type } from 'class-transformer';
import { ArrayMaxSize, Equals, IsArray, ValidateNested } from 'class-validator';

import { FORM_LIMITS } from '../form-limits';
import {
  CheckboxFieldDto,
  MultipleChoiceFieldDto,
} from './fields/choice-field.dto';
import {
  EmailFieldDto,
  TextFieldDto,
  TextareaFieldDto,
} from './fields/text-field.dto';

export type AnyFieldDto =
  | TextFieldDto
  | TextareaFieldDto
  | EmailFieldDto
  | MultipleChoiceFieldDto
  | CheckboxFieldDto;

/**
 * PRD §11: "Nested field DTOs are discriminated by field type."
 *
 * An unknown `type` leaves the object untransformed, so @ValidateNested
 * fails — an unrecognised field type cannot be saved.
 */
export class FormSchemaDto {
  @Equals(1, { message: 'Only schemaVersion 1 is supported' })
  schemaVersion: 1;

  /** PRD §6: 50 fields per form. */
  @IsArray()
  @ArrayMaxSize(FORM_LIMITS.MAX_FIELDS)
  @ValidateNested({ each: true })
  @Type(() => Object, {
    discriminator: {
      property: 'type',
      subTypes: [
        { value: TextFieldDto, name: 'text' },
        { value: TextareaFieldDto, name: 'textarea' },
        { value: EmailFieldDto, name: 'email' },
        { value: MultipleChoiceFieldDto, name: 'multiple_choice' },
        { value: CheckboxFieldDto, name: 'checkbox' },
      ],
    },
    keepDiscriminatorProperty: true,
  })
  fields: AnyFieldDto[];
}
