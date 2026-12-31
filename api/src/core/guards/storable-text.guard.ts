import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasUnstorableText } from '@shared/domain/storableText';
import type { Request } from 'express';
import { badRequest } from '../business/business-error';

const ACCEPTS_KEY = 'accepts-unstorable-text';

/** 保存できない文字を含む本文も受け取る口。要求ごと断ると失うものがある場合だけ付け、理由を書く */
export const AcceptsUnstorableText = (reason: string) =>
  SetMetadata(ACCEPTS_KEY, reason);

/**
 * #2391 DB に保存できない文字（U+0000、途中で切れた絵文字）を含む要求を 400 で断る。
 *
 * 項目ごとの検査だけでは、書き忘れた項目が書き込みで失敗して 500 になる。入口の 1 か所で全項目を見る。
 */
@Injectable()
export class StorableTextGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const accepts = this.reflector.getAllAndOverride<string | undefined>(
      ACCEPTS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (accepts !== undefined) return true;
    const request = context.switchToHttp().getRequest<Request>();
    if (hasUnstorableText([request.body, request.query, request.params]))
      throw badRequest('VALIDATION_ERROR', 'not_storable');
    return true;
  }
}
