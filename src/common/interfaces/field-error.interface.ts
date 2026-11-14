/**
 * A single field-level problem (docs/06-exceptions.md §1, PRD §12 "optional
 * field errors").
 *
 * The shape is deliberately the same whether the problem came from a DTO
 * decorator or from a hand-written rule, so a client can render both the same
 * way.
 */
export interface FieldError {
  /** Field path — a DTO property, or a form field ID like 'full_name'. */
  field: string;
  /** Machine-readable reason, e.g. 'required', 'duplicateId', 'range'. */
  rule: string;
  message: string;
}
