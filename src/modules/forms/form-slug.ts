import { randomBytes } from 'node:crypto';
import slugify from 'slugify';

/** forms.slug is varchar(32), so the whole thing has to fit in 32 chars. */
const SLUG_MAX_LENGTH = 32;
/** 4 random bytes → 8 hex chars, plus the '-' that joins them. */
const SUFFIX_BYTES = 4;
const SUFFIX_LENGTH = SUFFIX_BYTES * 2 + 1;
const BASE_MAX_LENGTH = SLUG_MAX_LENGTH - SUFFIX_LENGTH;

/**
 * Builds the public slug for a form: /f/:slug.
 *
 * The title is slugified for readability and a random suffix is appended —
 * the suffix is what makes the value unique, so two forms called "Feedback"
 * do not collide. A title that slugifies to nothing (emoji-only, CJK) falls
 * back to the suffix alone.
 */
export function generateFormSlug(title: string): string {
  const base = slugify(title, {
    lower: true,
    strict: true, // drop anything that is not [a-z0-9-]
    trim: true,
  }).slice(0, BASE_MAX_LENGTH);

  const suffix = randomBytes(SUFFIX_BYTES).toString('hex');

  return base.length > 0 ? `${base}-${suffix}` : suffix;
}
