import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { FormsModule } from '../forms/forms.module';
import { AnswerValidatorService } from './answer-validator.service';
import { CsvExportService } from './csv-export.service';
import { FormCeilingService } from './form-ceiling.service';
import { PublicFormsController } from './public-forms.controller';
import { SubmissionIdempotency } from './entities/submission-idempotency.entity';
import { Submission } from './entities/submission.entity';
import { SubmissionsController } from './submissions.controller';
import { SubmissionsService } from './submissions.service';

@Module({
  // Doc 17: the public read reuses FormsService.getPublishedForm rather than
  // querying the forms table from here — one place owns that lookup.
  imports: [
    TypeOrmModule.forFeature([Submission, SubmissionIdempotency]),
    FormsModule,
  ],
  controllers: [SubmissionsController, PublicFormsController],
  providers: [
    SubmissionsService,
    AnswerValidatorService,
    CsvExportService,
    FormCeilingService,
  ],
})
export class SubmissionsModule {}
