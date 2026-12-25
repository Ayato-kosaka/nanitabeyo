import { type CanActivate, Injectable } from '@nestjs/common';
import { notFound } from '../core/business';
import { aiServiceUrls } from './mcp.config';

/** AI サービスからの接続を提供していない環境では、存在しない URL として扱う */
@Injectable()
export class AiServiceGuard implements CanActivate {
  canActivate(): boolean {
    if (!aiServiceUrls()) throw notFound('NOT_FOUND');
    return true;
  }
}
