import type { INestApplicationContext, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request = require('supertest');
import { AppModule } from '../../../src/app.module';
import { APP_OPTIONS, configureApp } from '../../../src/app.setup';
import { PrismaService } from '../../../src/prisma/prisma.service';
import type { PrismaClient } from '../../../../shared/prisma/client';
import { runDb } from './db';
import { databaseName } from './env';

/** SQL と全部の記録を見たいときは `NB_LOG=1` を付ける。ふだんは «error» の記録だけを出す */
const isVerbose = process.env.NB_LOG === '1';
if (!isVerbose) {
  const print = console.log;
  console.log = (...args: unknown[]) => {
    if (String(args[0]).includes('"error_level":"error"')) print(...args);
  };
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type Reply<T = any> = {
  status: number;
  /** 成功なら中身だけ（`{ success, data }` を剥がした後） */
  data: T;
  /** 失敗のときの code */
  code: string | null;
  body: any;
};
/** 1 人（または 1 台）ぶんの «API を呼ぶ人»。画面と同じ見出しを付ける */
export type Caller = <T = any>(
  method: Method,
  path: string,
  body?: object,
) => Promise<Reply<T>>;

export type TestApi = {
  /** Service を直接呼ぶ（`api.get(LedgerWriter)`） */
  get: INestApplicationContext['get'];
  db: PrismaClient;
  caller: (headers?: Record<string, string>) => Caller;
  close: () => Promise<void>;
};

/**
 * 本番と同じ組み立ての API を、このファイル専用の DB で動かす。
 *
 *   let api: TestApi;
 *   beforeAll(async () => { api = await startTestApi(); });
 *   afterAll(() => api.close());
 *
 * DB はファイルに 1 つ。テストごとに消さず、`createTestStore(api)` で別の店を作って分ける。
 */
export async function startTestApi(
  options: { controllers?: Type[] } = {},
): Promise<TestApi> {
  runDb('clone', databaseName());
  const module = await Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>({
    ...APP_OPTIONS,
    logger: isVerbose ? undefined : ['error', 'fatal'],
  });
  configureApp(app);
  // 同時の要求を本当に同時に受けるため、supertest に毎回立てさせず 1 つの口で待つ
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Parameters<typeof request>[0];

  return {
    get: app.get.bind(app),
    db: app.get(PrismaService).prisma,
    caller:
      (headers = {}) =>
      async (method, path, body) => {
        const response = await request(server)
          [method](path)
          .set(headers)
          .send(body);
        const { body: json } = response;
        return {
          status: response.status,
          data: json?.success ? json.data : json,
          code: json?.errorCode ?? json?.code ?? null,
          body: json,
        };
      },
    close: async () => {
      await app.close();
      runDb('drop', databaseName());
    },
  };
}
