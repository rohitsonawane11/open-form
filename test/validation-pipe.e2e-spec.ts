import {
  Body,
  Controller,
  INestApplication,
  Post,
  Query,
  Get,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { VALIDATION_PIPE_OPTIONS } from '../src/common/pipes/validation.options';
import { CreateFormDto } from '../src/modules/forms/dto/create-form.dto';
import { UpdateFormDto } from '../src/modules/forms/dto/update-form.dto';
import { QueryFormsDto } from '../src/modules/forms/dto/query-forms.dto';

@Controller('t')
class T {
  @Post('create') create(@Body() dto: CreateFormDto) {
    return dto;
  }
  @Post('update') update(@Body() dto: UpdateFormDto) {
    return dto;
  }
  @Get('list') list(@Query() q: QueryFormsDto) {
    return { ...q, take: q.take, skip: q.skip };
  }
}

describe('global ValidationPipe (same options as main.ts)', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [T] }).compile();
    app = mod.createNestApplication();
    // The exact options main.ts boots with — no drift between them.
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('rejects userId smuggled into create', async () => {
    const r = await http()
      .post('/t/create')
      .send({ title: 'X', userId: 'abc' });
    console.log('userId ->', r.status, JSON.stringify(r.body.message));
    expect(r.status).toBe(400);
  });

  it('trims the title via @Transform', async () => {
    const r = await http().post('/t/create').send({ title: '  AC Feedback  ' });
    console.log('trim ->', r.status, JSON.stringify(r.body.title));
    expect(r.body.title).toBe('AC Feedback');
  });

  it('accepts the AC feedback schema through nested validation', async () => {
    const r = await http()
      .post('/t/update')
      .send({
        expectedDraftRevision: 0,
        schema: {
          schemaVersion: 1,
          fields: [
            {
              id: 'fld_rating',
              type: 'multiple_choice',
              label: 'Rate your AC',
              required: true,
              options: [1, 2, 3, 4, 5].map((n) => ({
                id: `opt_${n}`,
                label: String(n),
              })),
            },
          ],
        },
      });
    console.log('ac schema ->', r.status);
    expect(r.status).toBe(201);
  });

  it('rejects an unknown field type', async () => {
    const r = await http()
      .post('/t/update')
      .send({
        expectedDraftRevision: 0,
        schema: {
          schemaVersion: 1,
          fields: [{ id: 'f1', type: 'rating', label: 'x', required: true }],
        },
      });
    console.log('bad type ->', r.status, JSON.stringify(r.body.message));
    expect(r.status).toBe(400);
  });

  it('coerces query params to numbers and applies defaults', async () => {
    const r = await http().get('/t/list?page=2&limit=5&search=feed');
    console.log('query ->', r.status, JSON.stringify(r.body));
    expect(r.body.page).toBe(2);
    expect(r.body.skip).toBe(5);
  });

  it('rejects limit over 100 and an unknown query param', async () => {
    const over = await http().get('/t/list?limit=200');
    const unknown = await http().get('/t/list?evil=1');
    console.log('limit=200 ->', over.status, '| ?evil=1 ->', unknown.status);
    expect(over.status).toBe(400);
    expect(unknown.status).toBe(400);
  });
});
