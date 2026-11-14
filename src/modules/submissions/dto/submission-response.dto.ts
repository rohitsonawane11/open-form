import type { PublishedSnapshot } from '../../forms/types/form-schema.types';

/** PRD §8: what the respondent gets back. No private read access is granted. */
export class SubmissionReceiptDto {
  id: string;
  submittedAt: string;
  successMessage: string;
}

/**
 * What the owner-facing routes return.
 *
 * PRD §9: the detail view uses "the stored snapshot for human-readable
 * labels/options", so every row carries its own snapshot rather than the
 * client re-resolving answers against the form's current schema — which would
 * silently rewrite history after a republish.
 */
export class SubmissionResponseDto {
  id: string;
  formId: string;
  answers: Record<string, string | string[]>;
  schemaSnapshot: PublishedSnapshot;
  publicationVersion: number;
  createdAt: string;
}
