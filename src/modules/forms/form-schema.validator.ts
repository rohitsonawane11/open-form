import type { FieldError } from '../../common/interfaces/field-error.interface';
import type { Form } from './entities/form.entity';
import type { FormSchemaDto } from './dto/form-schema.dto';
import { FORM_LIMITS } from './form-limits';
import type { FormField, FormSchema } from './types/form-schema.types';

/**
 * The schema rules no decorator can express.
 *
 * docs/16-validation.md draws the line: the DTOs in dto/ own everything local
 * to one property — id pattern, label length, option count, `schemaVersion`,
 * the discriminated field type. What is left over is every rule that needs to
 * compare two things: two fields' ids, a min against a max, the serialized
 * size of the whole object. That is this file.
 *
 * Returns errors rather than throwing, so the publish path can collect these
 * alongside its own stricter checks before deciding a status code.
 *
 * NOT here, deliberately: "title required" and "at least one field". PRD §7
 * (target.md:164) makes those a condition of PUBLISHING, and an autosave of an
 * empty draft has to keep working.
 */
export function validateFormSchema(
  schema: FormSchemaDto | FormSchema,
): FieldError[] {
  const errors: FieldError[] = [];
  const fields: FormField[] = schema.fields ?? [];

  // The whole-schema bound. No per-field rule can express it, and @ArrayMaxSize
  // on the DTO only fires when the property is a real array.
  if (fields.length > FORM_LIMITS.MAX_FIELDS) {
    errors.push({
      field: 'fields',
      rule: 'maxItems',
      message: `A form cannot have more than ${FORM_LIMITS.MAX_FIELDS} fields.`,
    });
  }

  const seenFieldIds = new Set<string>();

  for (const field of fields) {
    // PRD §6: field IDs are stable and become JSONB answer keys and CSV
    // headers. Two fields sharing one would make a submission ambiguous.
    if (seenFieldIds.has(field.id)) {
      errors.push({
        field: `fields.${field.id}`,
        rule: 'duplicateId',
        message: `Duplicate field ID "${field.id}".`,
      });
    }
    seenFieldIds.add(field.id);

    errors.push(...validateOptions(field));
    errors.push(...validateRanges(field));
  }

  // PRD §6: "schema and submission body each at most 256 KiB." Checked on the
  // parsed object, not the request body, so it holds no matter how the client
  // formatted its JSON.
  const bytes = Buffer.byteLength(JSON.stringify(schema), 'utf8');
  if (bytes > FORM_LIMITS.MAX_SCHEMA_BYTES) {
    errors.push({
      field: 'schema',
      rule: 'maxSize',
      message: 'This form is too large to save.',
    });
  }

  return errors;
}

function validateOptions(field: FormField): FieldError[] {
  const errors: FieldError[] = [];
  const options = field.options;
  if (!options) return errors;

  const path = `fields.${field.id}.options`;
  const seenOptionIds = new Set<string>();

  for (const option of options) {
    // PRD §6/§8: "unique defined options". The answer stores the option id, so
    // a duplicate id makes the stored answer unresolvable.
    if (seenOptionIds.has(option.id)) {
      errors.push({
        field: path,
        rule: 'duplicateId',
        message: `Duplicate option ID "${option.id}" in "${field.label}".`,
      });
    }
    seenOptionIds.add(option.id);

    // @MaxLength allows '   ' — a blank label renders as an unpickable option.
    if (option.label.trim().length === 0) {
      errors.push({
        field: path,
        rule: 'required',
        message: `An option in "${field.label}" has no text.`,
      });
    }
  }

  return errors;
}

/** min/max pairs are each valid alone; only together can they contradict. */
function validateRanges(field: FormField): FieldError[] {
  const errors: FieldError[] = [];
  const validation = field.validation;
  if (!validation) return errors;

  const path = `fields.${field.id}.validation`;
  const { minLength, maxLength, minSelections, maxSelections } = validation;

  if (minLength != null && maxLength != null && minLength > maxLength) {
    errors.push({
      field: path,
      rule: 'range',
      message: `"${field.label}" has a minimum length longer than its maximum.`,
    });
  }

  if (
    minSelections != null &&
    maxSelections != null &&
    minSelections > maxSelections
  ) {
    errors.push({
      field: path,
      rule: 'range',
      message: `"${field.label}" asks for more selections than it allows.`,
    });
  }

  // A maximum above the option count is unreachable; a minimum above it makes
  // the field impossible to satisfy at all.
  const optionCount = field.options?.length;
  if (optionCount != null) {
    if (maxSelections != null && maxSelections > optionCount) {
      errors.push({
        field: path,
        rule: 'range',
        message: `"${field.label}" allows more selections than it has options.`,
      });
    }
    if (minSelections != null && minSelections > optionCount) {
      errors.push({
        field: path,
        rule: 'range',
        message: `"${field.label}" requires more selections than it has options.`,
      });
    }
  }

  return errors;
}

/**
 * The stricter set that only applies at publish time.
 *
 * PRD §7 (target.md:164): "Publication requires title, at least one field,
 * unique IDs, valid constraints and nonempty valid choices." The last three
 * are validateFormSchema's rules — reused here rather than restated, because
 * a draft that could not be saved must not become publishable by going
 * through a different door.
 *
 * The first two are deliberately NOT part of validateFormSchema: an empty,
 * untitled draft has to keep autosaving.
 */
export function validateForPublication(form: Form): FieldError[] {
  const errors: FieldError[] = [];
  const schema = form.draftSchema;
  const fields = schema?.fields ?? [];

  if (form.title.trim().length === 0) {
    errors.push({
      field: 'title',
      rule: 'required',
      message: 'A title is required to publish.',
    });
  }

  if (fields.length === 0) {
    errors.push({
      field: 'fields',
      rule: 'minItems',
      message: 'Add at least one field to publish.',
    });
  }

  // A choice field with no options is unanswerable. The DTO's @ArrayMinSize
  // catches this on save, but a draft stored before that rule existed — or
  // written by a future migration — would slip through to publication.
  for (const field of fields) {
    if (
      (field.type === 'multiple_choice' || field.type === 'checkbox') &&
      !field.options?.length
    ) {
      errors.push({
        field: `fields.${field.id}.options`,
        rule: 'required',
        message: `"${field.label}" needs at least one option.`,
      });
    }
  }

  errors.push(...validateFormSchema(schema));

  return errors;
}
