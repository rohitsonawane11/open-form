import { AnswerValidatorService } from './answer-validator.service';
import type { FieldOption, FormField } from '../forms/types/form-schema.types';

/**
 * Doc 16 part 2 and PRD §15: "All five field types reject wrong types, unknown
 * fields/options and invalid required answers."
 *
 * This service takes no repository, so unlike the rest of the suite it needs no
 * Nest testing module and no database.
 */
describe('AnswerValidatorService', () => {
  const validator = new AnswerValidatorService();

  const rulesOf = (errors: { rule: string }[]) =>
    errors.map((error) => error.rule).sort();

  const field = (over: Partial<FormField>): FormField =>
    ({ id: 'f1', label: 'Field', required: false, ...over }) as FormField;

  const OPTIONS: FieldOption[] = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' },
  ];

  const text = (over: Partial<FormField> = {}) =>
    field({ type: 'text', ...over });
  const email = (over: Partial<FormField> = {}) =>
    field({ type: 'email', ...over });
  const choice = (over: Partial<FormField> = {}) =>
    field({ type: 'multiple_choice', options: OPTIONS, ...over });
  const checkbox = (over: Partial<FormField> = {}) =>
    field({ type: 'checkbox', options: OPTIONS, ...over });

  describe('payload shape', () => {
    it.each([
      ['null', null],
      ['a string', 'nope'],
      ['a number', 42],
      ['an array', ['a']],
      ['undefined', undefined],
    ])('rejects %s with a single invalidType', (_label, payload) => {
      const result = validator.validate([], payload);

      expect(result.valid).toBe(false);
      expect(rulesOf(result.errors)).toEqual(['invalidType']);
      expect(result.errors[0].field).toBe('answers');
    });

    it('accepts an empty object when the form has no fields', () => {
      expect(validator.validate([], {})).toEqual({
        valid: true,
        answers: {},
        errors: [],
      });
    });
  });

  describe('unknown keys', () => {
    it('reports a submitted key that is not a field, rather than dropping it', () => {
      const result = validator.validate([text({ id: 'a' })], {
        a: 'hi',
        ghost: 'x',
      });

      expect(rulesOf(result.errors)).toEqual(['unknownField']);
      expect(result.errors[0].field).toBe('ghost');
    });
  });

  describe('required and absent', () => {
    const empties: [string, unknown][] = [
      ['absent', undefined],
      ['null', null],
      ['an empty string', ''],
      ['whitespace only', '   '],
    ];

    it.each(empties)('required + %s fails', (_label, value) => {
      const body = value === undefined ? {} : { f1: value };
      const result = validator.validate([text({ required: true })], body);

      expect(rulesOf(result.errors)).toEqual(['required']);
    });

    it.each(empties)('optional + %s stores nothing', (_label, value) => {
      const body = value === undefined ? {} : { f1: value };
      const result = validator.validate([text({ required: false })], body);

      expect(result.valid).toBe(true);
      expect(result.answers).toEqual({});
    });
  });

  describe('wrong JSON types', () => {
    it.each([
      ['a number for text', text(), 42],
      ['a number for email', email(), 42],
      ['an array for multiple_choice', choice(), ['a']],
      ['a string for checkbox', checkbox(), 'a'],
      ['a non-string inside a checkbox array', checkbox(), ['a', 7]],
    ])('rejects %s', (_label, def, value) => {
      expect(rulesOf(validator.validate([def], { f1: value }).errors)).toEqual([
        'invalidType',
      ]);
    });
  });

  describe('text', () => {
    it('stores the trimmed value', () => {
      expect(validator.validate([text()], { f1: '  hi  ' }).answers).toEqual({
        f1: 'hi',
      });
    });

    it('enforces the 10,000 ceiling even with no maxLength on the field', () => {
      expect(
        validator.validate([text()], { f1: 'x'.repeat(10_000) }).valid,
      ).toBe(true);
      expect(
        rulesOf(
          validator.validate([text()], { f1: 'x'.repeat(10_001) }).errors,
        ),
      ).toEqual(['maxLength']);
    });

    it('treats minLength and maxLength as inclusive bounds', () => {
      const min = [text({ validation: { minLength: 3 } })];
      expect(rulesOf(validator.validate(min, { f1: 'ab' }).errors)).toEqual([
        'minLength',
      ]);
      expect(validator.validate(min, { f1: 'abc' }).valid).toBe(true);

      const max = [text({ validation: { maxLength: 3 } })];
      expect(validator.validate(max, { f1: 'abc' }).valid).toBe(true);
      expect(rulesOf(validator.validate(max, { f1: 'abcd' }).errors)).toEqual([
        'maxLength',
      ]);
    });

    it('measures length after trimming', () => {
      const def = [text({ validation: { maxLength: 2 } })];
      expect(validator.validate(def, { f1: '  ab  ' }).valid).toBe(true);
    });
  });

  describe('email', () => {
    it('accepts a well-formed address', () => {
      expect(validator.validate([email()], { f1: 'a@b.co' }).valid).toBe(true);
    });

    it.each(['a@b', 'ab.co', 'a b@c.co', '@b.co'])('rejects %s', (value) => {
      expect(
        rulesOf(validator.validate([email()], { f1: value }).errors),
      ).toEqual(['isEmail']);
    });

    it('preserves casing — this is an answer, not an account identity', () => {
      expect(
        validator.validate([email()], { f1: 'Rohit@Example.COM' }).answers,
      ).toEqual({ f1: 'Rohit@Example.COM' });
    });

    it('caps length at 320 by default', () => {
      const at320 = `${'a'.repeat(315)}@b.co`;
      expect(validator.validate([email()], { f1: at320 }).valid).toBe(true);
      expect(
        rulesOf(validator.validate([email()], { f1: `a${at320}` }).errors),
      ).toEqual(['maxLength']);
    });
  });

  describe('multiple_choice', () => {
    it('stores a valid option id', () => {
      expect(validator.validate([choice()], { f1: 'a' }).answers).toEqual({
        f1: 'a',
      });
    });

    it('rejects an unknown option', () => {
      expect(
        rulesOf(validator.validate([choice()], { f1: 'zz' }).errors),
      ).toEqual(['unknownOption']);
    });

    it('does not accept a label in place of an id', () => {
      expect(
        rulesOf(validator.validate([choice()], { f1: 'A' }).errors),
      ).toEqual(['unknownOption']);
    });
  });

  describe('checkbox', () => {
    it('stores a valid selection', () => {
      expect(
        validator.validate([checkbox()], { f1: ['a', 'b'] }).answers,
      ).toEqual({ f1: ['a', 'b'] });
    });

    it('rejects a duplicate rather than silently deduplicating', () => {
      const result = validator.validate([checkbox()], { f1: ['a', 'a'] });

      expect(rulesOf(result.errors)).toEqual(['duplicateOption']);
      expect(result.answers).toEqual({});
    });

    it('emits one unknownOption however many ids are wrong', () => {
      expect(
        rulesOf(
          validator.validate([checkbox()], { f1: ['x', 'y', 'z'] }).errors,
        ),
      ).toEqual(['unknownOption']);
    });

    it('reports required only — not also minSelections — when empty', () => {
      const def = [
        checkbox({ required: true, validation: { minSelections: 2 } }),
      ];

      expect(rulesOf(validator.validate(def, { f1: [] }).errors)).toEqual([
        'required',
      ]);
    });

    it('applies minSelections to a non-empty selection', () => {
      const def = [checkbox({ validation: { minSelections: 2 } })];

      expect(rulesOf(validator.validate(def, { f1: ['a'] }).errors)).toEqual([
        'minSelections',
      ]);
    });

    it('applies maxSelections', () => {
      const def = [checkbox({ validation: { maxSelections: 1 } })];

      expect(
        rulesOf(validator.validate(def, { f1: ['a', 'b'] }).errors),
      ).toEqual(['maxSelections']);
    });
  });

  describe('cross-cutting', () => {
    it('rejects a field type it does not handle', () => {
      const unsupported = { ...text(), type: 'file' } as unknown as FormField;

      expect(
        rulesOf(validator.validate([unsupported], { f1: 'x' }).errors),
      ).toEqual(['unsupportedType']);
    });

    it('collects errors across every field instead of stopping at the first', () => {
      const result = validator.validate(
        [
          text({ id: 'a', required: true }),
          email({ id: 'b' }),
          checkbox({ id: 'c', validation: { maxSelections: 1 } }),
        ],
        { a: '  ', b: 'nope', c: ['a', 'b'], ghost: 1 },
      );

      expect(rulesOf(result.errors)).toEqual([
        'isEmail',
        'maxSelections',
        'required',
        'unknownField',
      ]);
    });

    it('never echoes a submitted value into a message (PRD §14)', () => {
      const result = validator.validate(
        [email({ id: 'b' }), choice({ id: 'c' }), checkbox({ id: 'd' })],
        { b: 'LEAK1@@', c: 'LEAK2', d: ['LEAK3'] },
      );

      const serialised = JSON.stringify(result.errors);
      for (const leak of ['LEAK1', 'LEAK2', 'LEAK3']) {
        expect(serialised).not.toContain(leak);
      }
    });

    it('validates against the snapshot, so an option deleted after publication still passes', () => {
      const asRendered = [choice({ options: [{ id: 'old', label: 'Old' }] })];

      expect(validator.validate(asRendered, { f1: 'old' }).valid).toBe(true);
    });
  });
});
