import type { FormField } from '../types/form-schema.types';

/**
 * GET /public/forms/:slug — what an anonymous visitor is allowed to see.
 *
 * PRD §8: "Do not return owner email, sessions or response data." Built field
 * by field rather than by omission: returning the entity, or a Partial of it,
 * would expose createdBy and draftSchema — every unpublished edit the owner
 * has made since the last publish.
 */
export class PublicFormDto {
  slug: string;

  /**
   * PRD §8: the submission echoes this back, and a stale value is rejected
   * with 409 FORM_CHANGED — so the renderer has to be told which version of
   * the form it is showing.
   */
  publicationVersion: number;

  title: string;
  description: string | null;
  fields: FormField[];
  submitText: string;
  successMessage: string;
}
