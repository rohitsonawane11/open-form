import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UuidParam } from '../../common/pipes/parse-uuid.pipe';
import { CreateFormDto } from './dto/create-form.dto';
import { PublishFormDto } from './dto/publish-form.dto';
import { QueryFormsDto } from './dto/query-forms.dto';
import { UpdateFormDto } from './dto/update-form.dto';
import { FormsService } from './forms.service';

/**
 * PRD §12 — the seven owner-facing form routes.
 *
 * JwtAuthGuard is registered globally (APP_GUARD in AuthModule) and no handler
 * here is marked @Public(), so every route requires a valid access token.
 *
 * Every method takes the owner id from @CurrentUser('sub') and hands it to a
 * service method that puts it in the query. There is no code path here that
 * fetches a form unscoped.
 *
 * TODO: PRD §4 also requires a verified email for form management; add
 * VerifiedEmailGuard here once it exists (doc 13).
 */
@Controller('forms')
export class FormsController {
  constructor(private readonly formsService: FormsService) {}

  @Post()
  create(@CurrentUser('sub') userId: string, @Body() dto: CreateFormDto) {
    return this.formsService.create(userId, dto);
  }

  @Get()
  findAll(@CurrentUser('sub') userId: string, @Query() query: QueryFormsDto) {
    return this.formsService.findAll(userId, query);
  }

  @Get(':formId')
  findOne(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
  ) {
    return this.formsService.findOwned(formId, userId);
  }

  @Patch(':formId')
  update(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Body() dto: UpdateFormDto,
  ) {
    return this.formsService.updateDraft(formId, userId, dto);
  }

  @Delete(':formId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
  ) {
    return this.formsService.remove(formId, userId);
  }

  @Post(':formId/publish')
  publish(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
    @Body() dto: PublishFormDto,
  ) {
    return this.formsService.publish(formId, userId, dto);
  }

  @Post(':formId/unpublish')
  unpublish(
    @CurrentUser('sub') userId: string,
    @Param('formId', UuidParam) formId: string,
  ) {
    return this.formsService.unpublish(formId, userId);
  }
}
