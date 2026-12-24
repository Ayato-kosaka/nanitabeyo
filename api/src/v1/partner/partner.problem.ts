import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import {
  PARTNER_PROBLEM_STATUS,
  type PartnerProblem,
  type PartnerProblemCode,
} from '@shared/contracts/partner';
import { BusinessException } from '../../core/business';
import { CLS_KEY_REQUEST_ID } from '../../core/cls/cls.constants';
import { AppLoggerService } from '../../core/logger/logger.service';
import {
  describeErrorForLog,
  payloadForLog,
} from '../../core/logger/payload-log-policy';
import { REQUEST_ID_HEADER } from '../../core/request-id/request-id.constants';

type Extra = {
  detail?: string;
  errors?: PartnerProblem['errors'];
  retryAfterSeconds?: number;
};

/** POS に返す失敗。`detail` と `errors` に、お客様の情報と届いた値を入れない */
export class PartnerProblemError extends HttpException {
  constructor(
    readonly code: PartnerProblemCode,
    readonly extra: Extra = {},
  ) {
    super(code, PARTNER_PROBLEM_STATUS[code]);
  }
}
export const problem = (code: PartnerProblemCode, extra?: Extra) =>
  new PartnerProblemError(code, extra);

const TITLES: Readonly<Record<PartnerProblemCode, string>> = {
  validation_failed: '送信内容に誤りがあります',
  invalid_key: '接続キーが無効です',
  scope_missing: 'この接続キーでは利用できません',
  connection_disabled: '店舗がこの連携を停止しています',
  launch_not_allowed: 'この方法では台帳の画面を開けません',
  not_found: '見つかりません',
  sequence_conflict: '同じ sequence で内容の異なる伝票が届いています',
  cursor_expired: 'この位置からの続きは取得できません',
  rate_limited: '呼び出し回数の上限を超えました',
  internal: '台帳側で処理できませんでした',
  maintenance: 'メンテナンス中です',
};

const CODE_OF_STATUS: Readonly<Record<number, PartnerProblemCode>> = {
  400: 'validation_failed',
  401: 'invalid_key',
  403: 'connection_disabled',
  404: 'not_found',
  413: 'validation_failed',
  422: 'validation_failed',
  429: 'rate_limited',
  503: 'maintenance',
};

function toProblem(exception: unknown): PartnerProblemError {
  if (exception instanceof PartnerProblemError) return exception;
  if (!(exception instanceof HttpException)) return problem('internal');
  const code = CODE_OF_STATUS[exception.getStatus()] ?? 'internal';
  const issues =
    exception instanceof BusinessException
      ? (exception.details?.issues as
          | { path: string; message: string }[]
          | undefined)
      : undefined;
  return problem(code, {
    errors: issues?.map(({ path, message }) => ({
      pointer: `/${path.replaceAll('.', '/')}`,
      message,
    })),
  });
}

/**
 * #2194 POS の開発者に返す失敗の形（RFC 9457 の problem+json）。
 *
 * 【設計】店向けの API と形を分ける。相手は既製の部品で読むので、公開された標準の形に合わせる。
 */
@Catch()
@Injectable()
export class PartnerProblemFilter implements ExceptionFilter {
  constructor(
    private readonly cls: ClsService,
    private readonly logger: AppLoggerService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const { code, extra } = toProblem(exception);
    const status = PARTNER_PROBLEM_STATUS[code];
    const requestId = this.cls.get<string | undefined>(CLS_KEY_REQUEST_ID);
    const isFailure = code === 'internal';
    this.logger[isFailure ? 'error' : 'warn'](
      'PartnerRequestFailed',
      'PartnerProblemFilter',
      {
        method: request.method,
        url: payloadForLog(request.url, null).url,
        statusCode: status,
        code,
        ...(isFailure ? { error: describeErrorForLog(exception) } : {}),
      },
    );
    const body: PartnerProblem = {
      type: 'about:blank',
      title: TITLES[code],
      status,
      code,
      ...(extra.detail ? { detail: extra.detail } : {}),
      ...(extra.errors ? { errors: extra.errors } : {}),
      ...(requestId ? { request_id: requestId } : {}),
    };
    if (requestId) response.setHeader(REQUEST_ID_HEADER, requestId);
    const wait =
      extra.retryAfterSeconds ?? (code === 'maintenance' ? 60 : null);
    if (wait) response.setHeader('Retry-After', String(wait));
    response
      .status(status)
      .type('application/problem+json')
      .send(JSON.stringify(body));
  }
}
