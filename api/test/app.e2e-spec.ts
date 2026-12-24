import { Test, TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request = require('supertest');
import { AppModule } from './../src/app.module';
import { APP_OPTIONS, configureApp } from '../src/app.setup';

describe('AppController (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication(APP_OPTIONS);
    configureApp(app);
    await app.init();
  });

  afterAll(() => app.close());

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect({ data: 'Hello World!', success: true });
  });

  it('/v1/hello (GET)', () => {
    return request(app.getHttpServer())
      .get('/v1/hello')
      .expect(200)
      .expect({ data: 'Hello from v1 from nanitabeyo', success: true });
  });

  it('/v2/hello (GET)', () => {
    return request(app.getHttpServer())
      .get('/v2/hello')
      .expect(200)
      .expect({ data: 'Hello from v2', success: true });
  });

  it('/v1/dish-media without a token (GET)', () => {
    return request(app.getHttpServer()).get('/v1/dish-media').expect(401);
  });
});
