import {
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * POST /public/forms/:slug/submissions — PRD §8/§11.
 *
 * `answers` is deliberately typed loosely here. PRD §11: "Dynamic answers are
 * validated by a schema-driven server service; validating only that answers is
 * an object is insufficient." The real check runs against the form's published
 * snapshot in SubmissionsService, because the rules live in the schema, not in
 * decorators — a decorator cannot know that `fld_topics` accepts exactly the
 * option IDs this form published this morning.
 */
export class CreateSubmissionDto {
  /**
   * PRD §8: echoed back from the public form. A stale value means the owner
   * republished while the respondent was typing → 409 FORM_CHANGED, so the
   * client can keep their input and prompt a reload.
   */
  @IsInt()
  @Min(1)
  publicationVersion: number;

  @IsObject()
  answers: Record<string, unknown>;

  /**
   * PRD §8: a decoy input. A match stores nothing and still returns a
   * success-shaped reply, so a bot cannot tell it was rejected.
   */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  honeypot?: string;
}
