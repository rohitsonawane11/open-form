import { validateFormSchema } from './form-schema.validator';
import { FORM_LIMITS } from './form-limits';
import type { FormSchema } from './types/form-schema.types';

/** The payload shape the PATCH route takes, used as the valid baseline. */
const acSchema: FormSchema = {
  schemaVersion: 1,
  fields: [
    {
      id: 'full_name',
      type: 'text',
      label: 'Your name',
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    },
    {
      id: 'liked',
      type: 'checkbox',
      label: 'What works well?',
      required: false,
      options: [
        { id: 'cooling', label: 'Cooling speed' },
        { id: 'noise', label: 'Noise level' },
        { id: 'power', label: 'Power bill' },
      ],
      validation: { minSelections: 1, maxSelections: 3 },
    },
  ],
};

const clone = (): FormSchema =>
  JSON.parse(JSON.stringify(acSchema)) as FormSchema;
const rules = (schema: FormSchema) =>
  validateFormSchema(schema).map((error) => `${error.field}: ${error.rule}`);

describe('validateFormSchema', () => {
  it('accepts the schema the PATCH payload sends', () => {
    expect(validateFormSchema(acSchema)).toEqual([]);
  });

  it('accepts an empty draft — "at least one field" is a publish rule', () => {
    expect(validateFormSchema({ schemaVersion: 1, fields: [] })).toEqual([]);
  });

  it('rejects two fields sharing an id', () => {
    const schema = clone();
    schema.fields[1].id = 'full_name';

    expect(rules(schema)).toContain('fields.full_name: duplicateId');
  });

  it('rejects two options sharing an id', () => {
    const schema = clone();
    schema.fields[1].options![1].id = 'cooling';

    expect(rules(schema)).toContain('fields.liked.options: duplicateId');
  });

  it('rejects a whitespace-only option label', () => {
    const schema = clone();
    schema.fields[1].options![0].label = '   ';

    expect(rules(schema)).toContain('fields.liked.options: required');
  });

  it('rejects minLength above maxLength', () => {
    const schema = clone();
    schema.fields[0].validation = { minLength: 90, maxLength: 80 };

    expect(rules(schema)).toContain('fields.full_name.validation: range');
  });

  it('rejects minSelections above maxSelections', () => {
    const schema = clone();
    schema.fields[1].validation = { minSelections: 3, maxSelections: 2 };

    expect(rules(schema)).toContain('fields.liked.validation: range');
  });

  it('rejects maxSelections above the option count', () => {
    const schema = clone();
    schema.fields[1].validation = { minSelections: 1, maxSelections: 4 };

    expect(rules(schema)).toContain('fields.liked.validation: range');
  });

  it('rejects more fields than the limit', () => {
    const schema: FormSchema = {
      schemaVersion: 1,
      fields: Array.from({ length: FORM_LIMITS.MAX_FIELDS + 1 }, (_, i) => ({
        id: `f_${i}`,
        type: 'text' as const,
        label: `Field ${i}`,
        required: false,
      })),
    };

    expect(rules(schema)).toContain('fields: maxItems');
  });

  it('rejects a schema over 256 KiB', () => {
    const schema = clone();
    // Under the field limit, over the byte limit — only the whole-schema
    // check can catch this.
    schema.fields[0].helpText = 'x'.repeat(FORM_LIMITS.MAX_SCHEMA_BYTES);

    expect(rules(schema)).toContain('schema: maxSize');
  });
});
