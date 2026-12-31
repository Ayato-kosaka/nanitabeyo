import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasUnstorableText } from '@shared/domain/storableText';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { badRequest, notFound } from '../business/business-error';

const ACCEPTS_KEY = 'accepts-unstorable-text';

/** 保存できない文字を含む本文も受け取る口。要求ごと断ると失うものがある場合だけ付け、理由を書く */
export const AcceptsUnstorableText = (reason: string) =>
  SetMetadata(ACCEPTS_KEY, reason);

/**
 * #2391 DB に保存できない文字（U+0000、途中で切れた絵文字）を含む要求を断る。
 *
 * 項目ごとの検査だけでは、書き忘れた項目が書き込みで失敗して 500 になる。入口の 1 か所で全項目を見る。
 * 権限の確認の後に見る（guard で見ると、ログインしていない人や、ほかの店の人への返事が変わる）。
 */
@Injectable()
export class StorableTextInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const accepts = this.reflector.getAllAndOverride<string | undefined>(
      ACCEPTS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (accepts === undefined) {
      const { body, query, params } = context
        .switchToHttp()
        .getRequest<Request<unknown, unknown, unknown>>();
      // パスの ID は、形の違う ID（IdPipe）と同じく «無い» と返す
      if (hasUnstorableText(params)) throw notFound('NOT_FOUND');
      if (hasUnstorableText([body, query]))
        throw badRequest('VALIDATION_ERROR', 'not_storable');
    }
    return next.handle();
  }
}
