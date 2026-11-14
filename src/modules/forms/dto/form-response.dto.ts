import { FormStatus } from '../entities/form.entity';
import type {
  FormSchema,
  FormSettings,
  PublishedSnapshot,
} from '../types/form-schema.types';

/**
 * What the owner-facing routes return — the shape only. The entity → DTO
 * mapping lives in mappers/form.mapper.ts, next to the other mappers.
 */
export class FormResponseDto {
  id: string;
  title: string;
  description: string | null;

  /** PRD §7: the public URL is /f/:slug. */
  slug: string;
  status: FormStatus;

  /** The editable field list — owner only. */
  draftSchema: FormSchema;
  draftSettings: FormSettings;

  /** PRD §6: the client must echo this back on the next autosave. */
  draftRevision: number;

  /** PRD §7/§8: null until first publish, and again after unpublish. */
  publishedSnapshot: PublishedSnapshot | null;
  publicationVersion: number;
  publishedAt: string | null;

  createdAt: string;
  updatedAt: string;
}
