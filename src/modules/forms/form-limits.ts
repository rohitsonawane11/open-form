/**
 * PRD §6: "Limits: 50 fields/form, 50 options/choice field, labels 200
 * characters, help text 1,000 characters, text answers 10,000 characters;
 * schema and submission body each at most 256 KiB. Enforce limits
 * server-side."
 */
export const FORM_LIMITS = {
  MAX_FIELDS: 50,
  MAX_OPTIONS: 50,
  MAX_LABEL_LENGTH: 200,
  MAX_HELP_TEXT_LENGTH: 1000,
  MAX_ANSWER_LENGTH: 10_000,
  MAX_SCHEMA_BYTES: 262_144,
} as const;

/** PRD §6: field and option IDs become CSV headers and JSONB keys. */
export const STABLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
