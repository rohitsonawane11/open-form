import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UuidParam } from '../../common/pipes/parse-uuid.pipe';
import { QuerySubmissionsDto } from './dto/query-submissions.dto';
import { SubmissionsService } from './submissions.service';

/**
 * PRD §12 — the four owner-facing response routes.
 *
 * Mounted under the parent form, because a response only has meaning inside
 * one: PRD §3 requires nested operations to verify "(form_id, response_id) and
 * ownership of the parent form". A flat /submissions/:id would make that
 * impossible to express in a single predicate.
 *
 * JwtAuthGuard is global (APP_GUARD in AuthModule) and nothing here is
 * @Public(), so every route requires a valid access token. Each handler takes
 * the owner id from @CurrentUser('sub') and hands it to a service method that
 * puts it in the query — there is no code path here that reads a submission
 * unscoped.
 *
 * PRD §3: another user's form, or a submission id that belongs to a different
 * form, returns 404 — never 403.
 *
 * TODO: PRD §4 also requires a verified email for response management; add
 * VerifiedEmailGuard here once it exists (doc 13).
 */
@Controller('forms/:formId/submissions')
export class SubmissionsController {
  constructor(private readonly submissionsService: SubmissionsService) {}

  /** PRD §9: paginated, submitted-time ordered, UTC date filtered. */
  @Get()
  findAll(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Query() query: QuerySubmissionsDto,
  ) {
    return this.submissionsService.findAll(formId, userId, query);
  }

  /**
   * PRD §12: "Register export before dynamic submission-detail routes."
   *
   * This declaration order is load-bearing — below @Get(':submissionId') Nest
   * would match "export" as a submission id and UuidParam would 400 it.
   * Do not reorder these two methods.
   */
  @Get('export')
  export(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Query() query: QuerySubmissionsDto,
  ): Promise<StreamableFile> {
    return this.submissionsService.exportCsv(formId, userId, query);
  }

  @Get(':submissionId')
  findOne(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Param('submissionId', UuidParam) submissionId: string,
  ) {
    return this.submissionsService.findOwned(formId, submissionId, userId);
  }

  /** PRD §9: deletion is permanent and reduces the retained response count. */
  @Delete(':submissionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Param('submissionId', UuidParam) submissionId: string,
  ) {
    return this.submissionsService.remove(formId, submissionId, userId);
  }
}
