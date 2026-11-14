import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';

import { Public } from '../../common/decorators/public.decorator';
import type { PublicFormDto } from '../forms/dto/public-form.dto';
import { FormsService } from '../forms/forms.service';
import { CreateSubmissionDto } from './dto/create-submission.dto';
import type { SubmissionReceiptDto } from './dto/submission-response.dto';
import { SubmissionsService } from './submissions.service';

/**
 * The anonymous half of the API (doc 17 §2). Separate from FormsController
 * because every route there is owner-scoped and guarded; mixing a @Public()
 * handler in among them is how an ownership check eventually gets forgotten.
 *
 * `/public/forms/:slug` backs the frontend's `/f/:slug` page.
 *
 * PRD §13: the public marker exempts authentication only — validation, payload
 * limits, the honeypot and rate limiting all still apply here.
 */
@Controller('public/forms')
export class PublicFormsController {
  constructor(
    private readonly formsService: FormsService,
    private readonly submissionsService: SubmissionsService,
  ) {}

  @Public()
  @Get(':slug')
  getPublished(@Param('slug') slug: string): Promise<PublicFormDto> {
    return this.formsService.getPublishedForm(slug);
  }

  /**
   * PRD §8: anonymous submission, validated against the *current* published
   * snapshot — not against whatever the client believes it is filling in.
   *
   * Returns 201 by Nest's default for POST, which is what PRD §8 specifies.
   *
   * The Idempotency-Key is read as a raw header rather than a DTO field
   * because it is transport, not payload: it is scoped to the form for 24
   * hours and must never be logged (PRD §11).
   *
   * TODO: apply the PRD §8 limit of ten submissions/minute/IP/form with
   * @Throttle once ThrottlerModule is wired (doc 11).
   */
  @Public()
  @Post(':slug/submissions')
  submit(
    @Param('slug') slug: string,
    @Body() dto: CreateSubmissionDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<SubmissionReceiptDto> {
    return this.submissionsService.submit(slug, dto, idempotencyKey);
  }
}
