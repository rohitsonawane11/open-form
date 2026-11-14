import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Template } from './entities/template.entity';
import { TemplatesController } from './templates.controller';
import { TemplatesService } from './templates.service';

@Module({
  imports: [TypeOrmModule.forFeature([Template])],
  controllers: [TemplatesController],
  providers: [TemplatesService],
  // FormsModule clones a template's schema when POST /forms carries a
  // templateId. One direction only — templates never import forms.
  exports: [TemplatesService],
})
export class TemplatesModule {}
