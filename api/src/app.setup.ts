import { ValidationPipe, VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NestApplicationOptions } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { env } from './core/config/env';
import { ApiExceptionFilter } from './core/filters/api-exception.filter';
import { AppLoggerService } from './core/logger/logger.service';

/** #2194 webhook の署名は «届いたままの本文» でしか確かめられない（`req.rawBody`） */
export const APP_OPTIONS: NestApplicationOptions = { rawBody: true };

/**
 * アプリ全体の設定。本番の起動（main.ts）と結合テストが同じものを使う。
 * テスト側に書き写すと、本番だけ直ったときにテストが古い挙動を守り続ける。
 */
export function configureApp(app: NestExpressApplication): void {
  // ★ 計測ミドルウェア（最上流）
  app.use((req: any, _res, next) => {
    const now = Date.now();
    req._t0 = now; // ヘッダ受信時刻
    // リクエストボディを受信し終わった時点（body-parser 前でも 'end' は発火する）
    req.on('end', () => {
      req._tBodyEnd = Date.now();
    });
    next();
  });

  // #2194 切れていた端末は、溜まった操作を 50 件まとめて送る。既定の 100KB ではメモの長い店で入らない
  app.useBodyParser('json', { limit: '1mb' });

  app.enableVersioning({
    type: VersioningType.URI,
  });

  app.enableCors({
    // CORS_ORIGIN はカンマ区切りで複数指定可能（env.ts で string[] に変換済み）
    origin: [...env.CORS_ORIGIN, ...env.BUSINESS_CORS_ORIGIN],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // #1052 x-app-language は非 safelisted ヘッダなので、許可リストへ足さないと
    // web 版の preflight がすべて拒否され、認証済み API 呼び出しが一律失敗する。
    // fetchWithAuth が全リクエストへ付けるため、漏れると影響範囲が全画面になる。
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-app-version',
      'x-app-language',
      // #2194 店向けの画面。共用端末の «いまの操作者» と、画面の版
      'x-staff-session',
      'x-step-up',
      'x-business-app-version',
    ],
    exposedHeaders: ['x-request-id', 'x-cloud-trace-context', 'retry-after'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true, // plain→class 変換を有効に
      transformOptions: {
        // ★ ここがポイント
        enableImplicitConversion: true, // "50" → 50
      },
      whitelist: true,
      forbidUnknownValues: false,
    }),
  );

  app.useGlobalFilters(
    new ApiExceptionFilter(app.get(ClsService), app.get(AppLoggerService)),
  );
}
