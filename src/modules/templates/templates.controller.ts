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

import { UuidParam } from '../../common/pipes/parse-uuid.pipe';
import { CreateTemplateDto } from './dto/create-template.dto';
import { QueryTemplatesDto } from './dto/query-templates.dto';
import type { TemplateResponseDto } from './dto/template-response.dto';
import { UpdateTemplateDto } from './dto/update-template.dto';
import { TemplatesService } from './templates.service';

/**
 * CRUD over the template catalogue.
 *
 * JwtAuthGuard is global (APP_GUARD in AuthModule) and nothing here is
 * @Public(), so every route requires a valid access token.
 *
 * Creating a FORM from a template is not here — it is POST /forms with a
 * `templateId`, so there is one way to create a form rather than two.
 */
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templatesService: TemplatesService) {}

  @Post()
  create(@Body() dto: CreateTemplateDto): Promise<TemplateResponseDto> {
    return this.templatesService.create(dto);
  }

  @Get()
  findAll(@Query() query: QueryTemplatesDto) {
    return this.templatesService.findAll(query);
  }

  @Get(':templateId')
  findOne(
    @Param('templateId', UuidParam) templateId: string,
  ): Promise<TemplateResponseDto> {
    return this.templatesService.findOne(templateId);
  }

  @Patch(':templateId')
  update(
    @Param('templateId', UuidParam) templateId: string,
    @Body() dto: UpdateTemplateDto,
  ): Promise<TemplateResponseDto> {
    return this.templatesService.update(templateId, dto);
  }

  @Delete(':templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('templateId', UuidParam) templateId: string): Promise<void> {
    return this.templatesService.remove(templateId);
  }
}
