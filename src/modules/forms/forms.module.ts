import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { TemplatesModule } from '../templates/templates.module';
import { Form } from './entities/form.entity';
import { FormsController } from './forms.controller';
import { FormsService } from './forms.service';

@Module({
  // TemplatesModule so POST /forms can clone a template's schema. One
  // direction only — templates never import forms.
  imports: [TypeOrmModule.forFeature([Form]), TemplatesModule],
  controllers: [FormsController],
  providers: [FormsService],
  // Doc 17: SubmissionsModule needs the published snapshot and slug lookup.
  exports: [FormsService, TypeOrmModule],
})
export class FormsModule {}
