import { PartialType } from '@nestjs/mapped-types';

import { CreateTemplateDto } from './create-template.dto';

/** PATCH /templates/:templateId — every field optional. */
export class UpdateTemplateDto extends PartialType(CreateTemplateDto) {}
