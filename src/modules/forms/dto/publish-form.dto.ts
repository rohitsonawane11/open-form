import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

/** POST /forms/:formId/publish — PRD §11: publishing also carries the expected revision. */
export class PublishFormDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedDraftRevision: number;
}
