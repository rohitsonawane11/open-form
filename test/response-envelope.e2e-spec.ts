import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Post,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import type { CanActivate, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsNotEmpty, IsString } from 'class-validator';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ApiResponseModule } from '../src/common/api-response.module';
import { apiResponse } from '../src/common/helpers/response.helper';

class ExampleDto {
  @IsString()
  @IsNotEmpty()
  name: string;
}

@Injectable()
class RejectRequestGuard implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException('Authentication required');
  }
}

@Controller('response-test')
class ResponseTestController {
  @Get('object')
  object() {
    return { id: 'one' };
  }

  @Get('array')
  array() {
    return [{ id: 'one' }, { id: 'two' }];
  }

  @Get('empty-array')
  emptyArray() {
    return [];
  }

  @Get('domain-fields')
  domainFields() {
    return { data: { id: 'one' }, message: 'Stored content', success: false };
  }

  @Get('paginated')
  paginated() {
    return apiResponse([{ id: 'three' }], {
      message: 'Forms fetched',
      meta: { page: 2, limit: 2, total: 3, totalPages: 2, hasNextPage: false },
    });
  }

  @Get('empty')
  empty() {
    return undefined;
  }

  @Get('false')
  falseValue() {
    return false;
  }

  @Post('created')
  created() {
    return apiResponse({ id: 'new' }, { message: 'Created' });
  }

  @Post('validate')
  validate(@Body(new ValidationPipe()) body: ExampleDto) {
    return body;
  }

  @Get('bad-request')
  badRequest() {
    throw new BadRequestException('Invalid request');
  }

  @Get('protected')
  @UseGuards(RejectRequestGuard)
  protectedRoute() {
    return { secret: 'must never be returned' };
  }

  @Get('conflict')
  conflict() {
    throw new ConflictException('Email is already registered');
  }

  @Get('unexpected')
  unexpected() {
    throw new Error('Private database details');
  }

  @Get('no-content')
  @HttpCode(204)
  noContent() {
    return undefined;
  }

  @Get('file')
  file() {
    return new StreamableFile(Buffer.from('example download'), {
      type: 'text/plain',
    });
  }
}

describe('API response envelope (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ApiResponseModule],
      controllers: [ResponseTestController],
      providers: [RejectRequestGuard],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useLogger(false);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['object', { id: 'one' }],
    ['array', [{ id: 'one' }, { id: 'two' }]],
    ['empty-array', []],
    ['empty', null],
    ['false', false],
    [
      'domain-fields',
      { data: { id: 'one' }, message: 'Stored content', success: false },
    ],
  ])('preserves the actual data for %s', async (route, data) => {
    await request(app.getHttpServer())
      .get(`/response-test/${route}`)
      .expect(200)
      .expect({ success: true, message: 'Request successful', meta: {}, data });
  });

  it('uses the explicit message and pagination metadata without double wrapping', async () => {
    await request(app.getHttpServer())
      .get('/response-test/paginated')
      .expect(200)
      .expect({
        success: true,
        message: 'Forms fetched',
        meta: {
          page: 2,
          limit: 2,
          total: 3,
          totalPages: 2,
          hasNextPage: false,
        },
        data: [{ id: 'three' }],
      });
  });

  it('preserves the successful POST status', async () => {
    await request(app.getHttpServer())
      .post('/response-test/created')
      .expect(201)
      .expect({
        success: true,
        message: 'Created',
        meta: {},
        data: { id: 'new' },
      });
  });

  it.each([
    ['bad-request', 400, 'Invalid request'],
    ['protected', 401, 'Authentication required'],
    ['conflict', 409, 'Email is already registered'],
    ['unexpected', 500, 'Internal server error'],
  ])(
    'formats %s failures and preserves their HTTP status',
    async (route, status, message) => {
      await request(app.getHttpServer())
        .get(`/response-test/${route}`)
        .expect(status)
        .expect({ success: false, message, meta: {}, data: null });
    },
  );

  it('formats missing-route errors', async () => {
    const response = await request(app.getHttpServer())
      .get('/missing')
      .expect(404);
    expect(response.body).toMatchObject({
      success: false,
      meta: {},
      data: null,
    });
    expect(response.body).toHaveProperty('message', expect.any(String));
  });

  it('keeps validation messages as a string and exposes individual errors in meta', async () => {
    const response = await request(app.getHttpServer())
      .post('/response-test/validate')
      .send({})
      .expect(400);
    const body = response.body as {
      success: boolean;
      message: string;
      meta: { errors: string[] };
      data: null;
    };
    expect(body.success).toBe(false);
    expect(body.data).toBeNull();
    expect(body.meta.errors).toEqual(
      expect.arrayContaining([
        'name must be a string',
        'name should not be empty',
      ]),
    );
    expect(body.message).toBe(body.meta.errors.join('; '));
  });

  it('formats malformed JSON as a 400 failure', async () => {
    const response = await request(app.getHttpServer())
      .post('/response-test/validate')
      .set('Content-Type', 'application/json')
      .send('{invalid')
      .expect(400);
    expect(response.body).toMatchObject({
      success: false,
      meta: {},
      data: null,
    });
    expect(response.body).toHaveProperty('message', expect.any(String));
  });

  it('leaves 204 responses bodyless', async () => {
    const response = await request(app.getHttpServer())
      .get('/response-test/no-content')
      .expect(204);
    expect(response.text).toBe('');
  });

  it('does not wrap file downloads in JSON', async () => {
    await request(app.getHttpServer())
      .get('/response-test/file')
      .expect(200)
      .expect('Content-Type', /text\/plain/)
      .expect('example download');
  });
});
