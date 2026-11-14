/**
 * The JSONB shapes stored on the forms row. PRD §7: the field list is a JSON
 * document, not a table — a published form must be frozen and every response
 * keeps its own copy of the schema it was validated against, which a mutable
 * `form_fields` table could not express without full version history.
 */

export type FieldType =
  'text' | 'textarea' | 'email' | 'multiple_choice' | 'checkbox';

export interface FieldOption {
  /** PRD §6: option IDs are stable. Answers store this, never the label. */
  id: string;
  label: string;
}

export interface FieldValidation {
  minLength?: number;
  maxLength?: number;
  minSelections?: number;
  maxSelections?: number;
}

export interface FormField {
  /** PRD §6: "Field and option IDs are stable." Renaming a label never changes this. */
  id: string;
  type: FieldType;
  label: string;
  helpText?: string;
  placeholder?: string;
  required: boolean;
  /** multiple_choice and checkbox only. */
  options?: FieldOption[];
  validation?: FieldValidation;
}

export interface FormSchema {
  schemaVersion: 1;
  fields: FormField[];
}

export interface FormSettings {
  submitText?: string;
  successMessage?: string;
}

/**
 * PRD §7: publishing snapshots title, description, fields, submit text and
 * success message. This is what the public form renders from — draft edits
 * never touch it.
 */
export interface PublishedSnapshot {
  schemaVersion: 1;
  title: string;
  description: string | null;
  fields: FormField[];
  submitText: string;
  successMessage: string;
  publishedAt: string;
}

export const EMPTY_FORM_SCHEMA: FormSchema = { schemaVersion: 1, fields: [] };
