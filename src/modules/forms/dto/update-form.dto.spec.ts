import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateFormDto } from './update-form.dto';

const errs = (body: unknown) =>
  validateSync(plainToInstance(UpdateFormDto, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

const flatten = (es: any[], path = ''): string[] =>
  es.flatMap((e: any) => [
    ...Object.values(e.constraints ?? {}).map(
      (m) => `${path}${e.property}: ${m as string}`,
    ),
    ...flatten(e.children ?? [], `${path}${e.property}.`),
  ]);

const acForm: any = {
  expectedDraftRevision: 0,
  title: 'AC Feedback',
  schema: {
    schemaVersion: 1,
    fields: [
      {
        id: 'fld_rating',
        type: 'multiple_choice',
        label: 'Rate your AC',
        required: true,
        options: [1, 2, 3, 4, 5].map((n) => ({
          id: `opt_${n}`,
          label: String(n),
        })),
      },
      {
        id: 'fld_source',
        type: 'multiple_choice',
        label: 'Where did you hear about us?',
        required: true,
        options: [
          { id: 'opt_youtube', label: 'YouTube' },
          { id: 'opt_instagram', label: 'Instagram' },
          { id: 'opt_other', label: 'Other' },
        ],
      },
      {
        id: 'fld_source_other',
        type: 'text',
        label: 'If other, where?',
        required: false,
        validation: { maxLength: 200 },
      },
    ],
  },
  settings: { submitText: 'Send feedback' },
};
const clone = () => JSON.parse(JSON.stringify(acForm));

describe('UpdateFormDto', () => {
  it('accepts the AC feedback form', () => {
    expect(flatten(errs(acForm))).toEqual([]);
  });

  it('rejects an unknown field type', () => {
    const bad = clone();
    bad.schema.fields[0].type = 'rating';
    console.log('unknown type ->', flatten(errs(bad)));
    expect(flatten(errs(bad)).length).toBeGreaterThan(0);
  });

  it('rejects a choice field with no options', () => {
    const bad = clone();
    bad.schema.fields[1].options = [];
    console.log('no options ->', flatten(errs(bad)));
    expect(flatten(errs(bad)).length).toBeGreaterThan(0);
  });

  it('rejects a bad option id', () => {
    const bad = clone();
    bad.schema.fields[1].options[0].id = 'opt youtube!';
    console.log('bad option id ->', flatten(errs(bad)));
    expect(flatten(errs(bad)).length).toBeGreaterThan(0);
  });

  it('requires expectedDraftRevision', () => {
    const bad = clone();
    delete bad.expectedDraftRevision;
    console.log('missing revision ->', flatten(errs(bad)));
    expect(flatten(errs(bad)).length).toBeGreaterThan(0);
  });

  it('rejects userId smuggled into the body', () => {
    console.log('userId ->', flatten(errs({ ...acForm, userId: 'x' })));
    expect(flatten(errs({ ...acForm, userId: 'x' })).length).toBeGreaterThan(0);
  });

  it('enforces the 50-field limit', () => {
    const many = {
      ...acForm,
      schema: {
        schemaVersion: 1,
        fields: Array.from({ length: 60 }, (_, i) => ({
          id: `fld_${i}`,
          type: 'text',
          label: `F${i}`,
          required: false,
        })),
      },
    };
    console.log('60 fields ->', flatten(errs(many)));
    expect(flatten(errs(many)).length).toBeGreaterThan(0);
  });
});
