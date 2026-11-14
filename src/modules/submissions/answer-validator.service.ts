import { Injectable } from '@nestjs/common';

import type { FieldError } from '../../common/interfaces/field-error.interface';
import { FORM_LIMITS } from '../forms/form-limits';
import type { FormField } from '../forms/types/form-schema.types';

/**
 * What `validate` hands back. `answers` holds only values that passed every
 * check for their field, so a caller that sees `valid: true` can store it
 * without re-inspecting anything.
 */
export interface ValidationOutcome {
  valid: boolean;
  answers: Record<string, string | string[]>;
  errors: FieldError[];
}

/** What a field-level routine returns: a cleaned value, or the reasons it failed. */
interface FieldOutcome {
  value?: string | string[];
  errors: FieldError[];
}

/**
 * Deliberately conservative. The goal is to reject obvious nonsense, not to
 * adjudicate RFC 5322 — the only real proof of a working address is a
 * delivered message.
 */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/** PRD §4 caps an address at 320 characters; a field may lower it, not raise it. */
const DEFAULT_EMAIL_MAX_LENGTH = 320;

/**
 * PRD §11 — "Dynamic answers are validated by a schema-driven server service;
 * validating only that answers is an object is insufficient."
 *
 * Layer 5 of the six validation layers (doc 20 §3): the only one that knows
 * what this particular form asked for.
 *
 * Three properties this class preserves:
 *
 *   - **Pure.** No repository, no DataSource, nothing awaited externally. That
 *     is what makes it unit-testable without Postgres.
 *   - **Snapshot-driven.** `fields` always comes from the published snapshot the
 *     respondent's page was rendered from, never `form.draftSchema`. PRD §7:
 *     "Each response stores the snapshot used to validate it." Reading the draft
 *     instead reintroduces exactly the bug snapshots exist to prevent.
 *   - **Quiet.** No message ever contains the submitted value. These strings
 *     reach logs and HTTP responses, and on an email field the value is
 *     personal data (PRD §14).
 *
 * Publication state, honeypot, idempotency and rate limiting are NOT handled
 * here — they belong to the submit transaction in SubmissionsService.
 *
 * @see docs/answer-validator-pseudocode.md for the step-by-step specification.
 */
@Injectable()
export class AnswerValidatorService {
  /**
   * Validate a raw answers payload against a snapshot's fields.
   *
   * Never throws for invalid input; the caller turns `valid: false` into a 422.
   */
  validate(fields: FormField[], rawAnswers: unknown): ValidationOutcome {
    const errors: FieldError[] = [];
    const answers: Record<string, string | string[]> = {};

    // PRD §8: the payload itself must be a plain object. An array passes
    // `typeof === 'object'`, so it needs its own check.
    if (
      typeof rawAnswers !== 'object' ||
      rawAnswers === null ||
      Array.isArray(rawAnswers)
    ) {
      return {
        valid: false,
        answers: {},
        errors: [
          {
            field: 'answers',
            rule: 'invalidType',
            message: 'Answers must be an object.',
          },
        ],
      };
    }

    const submitted = rawAnswers as Record<string, unknown>;
    const knownIds = new Set(fields.map((field) => field.id));

    // PRD §8: "Reject unknown field IDs." An error, not a silent drop —
    // dropping lets a respondent believe an answer was recorded when it
    // never was.
    for (const key of Object.keys(submitted)) {
      if (!knownIds.has(key)) {
        errors.push({
          field: key,
          rule: 'unknownField',
          message: `"${key}" is not a field on this form.`,
        });
      }
    }

    // Walk the schema, not the payload: iterating `fields` is what catches a
    // required answer that was never sent at all.
    for (const field of fields) {
      const value = submitted[field.id];

      // PRD §8: "Missing/null optional answers are absent; required null is
      // invalid." Absent and null are deliberately the same thing.
      if (value === undefined || value === null) {
        if (field.required) {
          errors.push(this.requiredError(field));
        }
        continue;
      }

      const result = this.validateField(field, value);

      if (result.errors.length > 0) {
        errors.push(...result.errors);
      } else if (result.value !== undefined) {
        answers[field.id] = result.value;
      }
    }

    // Every error, not just the first: the respondent fixes the whole form in
    // one pass rather than discovering problems one submit at a time.
    return { valid: errors.length === 0, answers, errors };
  }

  /** Dispatch on `field.type`. */
  private validateField(field: FormField, value: unknown): FieldOutcome {
    switch (field.type) {
      case 'text':
      case 'textarea':
        return this.validateText(field, value);
      case 'email':
        return this.validateEmail(field, value);
      case 'multiple_choice':
        return this.validateChoice(field, value);
      case 'checkbox':
        return this.validateCheckbox(field, value);
      default:
        // Unreachable through the DTOs, but the snapshot is JSONB and this
        // runs against stored data. File upload and friends are deferred
        // (PRD §2); falling through would mark them valid.
        return {
          errors: [
            {
              field: field.id,
              rule: 'unsupportedType',
              message: 'This field type is not supported.',
            },
          ],
        };
    }
  }

  /** `text` and `textarea`. */
  private validateText(field: FormField, value: unknown): FieldOutcome {
    // PRD §8: "wrong JSON types". A number that would coerce cleanly is still
    // not a string.
    if (typeof value !== 'string') {
      return { errors: [this.typeError(field, 'text')] };
    }

    const trimmed = value.trim();

    // PRD §8 names whitespace-only required strings specifically.
    if (field.required && trimmed.length === 0) {
      return { errors: [this.requiredError(field)] };
    }

    // An optional field answered with only whitespace is simply absent.
    if (trimmed.length === 0) {
      return { errors: [] };
    }

    // PRD §6: a storage ceiling, independent of what the field configures.
    if (trimmed.length > FORM_LIMITS.MAX_ANSWER_LENGTH) {
      return {
        errors: [
          {
            field: field.id,
            rule: 'maxLength',
            message: `"${field.label}" is too long.`,
          },
        ],
      };
    }

    const errors: FieldError[] = [];
    const min = field.validation?.minLength;
    const max = field.validation?.maxLength;

    if (min != null && trimmed.length < min) {
      errors.push({
        field: field.id,
        rule: 'minLength',
        message: `"${field.label}" must be at least ${min} characters.`,
      });
    }
    if (max != null && trimmed.length > max) {
      errors.push({
        field: field.id,
        rule: 'maxLength',
        message: `"${field.label}" must be at most ${max} characters.`,
      });
    }

    // Store what was validated: the trimmed form, not the original.
    return { value: trimmed, errors };
  }

  /** `email`. */
  private validateEmail(field: FormField, value: unknown): FieldOutcome {
    if (typeof value !== 'string') {
      return { errors: [this.typeError(field, 'text')] };
    }

    const trimmed = value.trim();

    if (trimmed.length === 0) {
      return field.required
        ? { errors: [this.requiredError(field)] }
        : { errors: [] };
    }

    const max = field.validation?.maxLength ?? DEFAULT_EMAIL_MAX_LENGTH;
    if (trimmed.length > max) {
      return {
        errors: [
          {
            field: field.id,
            rule: 'maxLength',
            message: `"${field.label}" is too long.`,
          },
        ],
      };
    }

    if (!EMAIL_PATTERN.test(trimmed)) {
      return {
        errors: [
          {
            field: field.id,
            rule: 'isEmail',
            message: `"${field.label}" must be a valid email address.`,
          },
        ],
      };
    }

    // NOT lowercased. PRD §4's normalisation applies to
    // users.normalized_email — an account identity. This is a respondent's
    // answer, stored as given.
    return { value: trimmed, errors: [] };
  }

  /** `multiple_choice` — one option id, never a label. */
  private validateChoice(field: FormField, value: unknown): FieldOutcome {
    if (typeof value !== 'string') {
      return { errors: [this.typeError(field, 'a single option ID')] };
    }

    // Resolved against the SNAPSHOT's options, which is the payoff of the
    // snapshot design: an option deleted after publication is still accepted
    // from a page rendered before the change.
    const known = field.options?.some((option) => option.id === value) ?? false;

    if (!known) {
      return { errors: [this.unknownOptionError(field)] };
    }

    return { value, errors: [] };
  }

  /** `checkbox` — a list of option ids. Accumulates rather than failing fast. */
  private validateCheckbox(field: FormField, value: unknown): FieldOutcome {
    if (!Array.isArray(value)) {
      return { errors: [this.typeError(field, 'an array of option IDs')] };
    }

    if (value.some((entry: unknown) => typeof entry !== 'string')) {
      return { errors: [this.typeError(field, 'an array of option IDs')] };
    }

    const selected = value as string[];
    const errors: FieldError[] = [];

    // PRD §6/§8: "unique defined options". An error, not a silent dedupe — a
    // client sending the same option twice has a bug the respondent should
    // hear about.
    if (new Set(selected).size !== selected.length) {
      errors.push({
        field: field.id,
        rule: 'duplicateOption',
        message: `"${field.label}" has a repeated selection.`,
      });
    }

    const validIds = new Set(field.options?.map((option) => option.id) ?? []);
    // One message however many ids are wrong; six copies of the same sentence
    // is noise, not detail.
    if (selected.some((id) => !validIds.has(id))) {
      errors.push(this.unknownOptionError(field));
    }

    if (field.required && selected.length === 0) {
      errors.push({
        field: field.id,
        rule: 'required',
        message: `Select at least one option for "${field.label}".`,
      });
    }

    const min = field.validation?.minSelections;
    const max = field.validation?.maxSelections;

    // The non-empty guard matters: an empty selection is already covered by
    // the required check, and without it a required-but-empty field would
    // report two errors for one mistake.
    if (min != null && selected.length > 0 && selected.length < min) {
      errors.push({
        field: field.id,
        rule: 'minSelections',
        message: `Select at least ${min} options for "${field.label}".`,
      });
    }
    if (max != null && selected.length > max) {
      errors.push({
        field: field.id,
        rule: 'maxSelections',
        message: `Select at most ${max} options for "${field.label}".`,
      });
    }

    if (errors.length > 0) {
      return { errors };
    }

    return { value: selected, errors: [] };
  }

  /** Wrong-JSON-type error. Names what was expected, never what was sent. */
  private typeError(field: FormField, expected: string): FieldError {
    return {
      field: field.id,
      rule: 'invalidType',
      message: `"${field.label}" must be ${expected}.`,
    };
  }

  private requiredError(field: FormField): FieldError {
    return {
      field: field.id,
      rule: 'required',
      message: `"${field.label}" is required.`,
    };
  }

  /**
   * Shared by both choice types. Deliberately does not name the offending id:
   * these messages reach logs and responses (PRD §14).
   */
  private unknownOptionError(field: FormField): FieldError {
    return {
      field: field.id,
      rule: 'unknownOption',
      message: `That is not a valid choice for "${field.label}".`,
    };
  }
}
